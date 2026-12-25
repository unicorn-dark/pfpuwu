import { json } from "@sveltejs/kit";
import { env as privateEnv } from "$env/dynamic/private";
import { supabase } from "$lib/supabaseClient";
import {
  MEME_PUBLIC_COLUMNS,
  getCachedMemeQuery,
  setCachedMemeQuery,
  getCachedMemeStats,
  setCachedMemeStats,
} from "$lib/server/memeCache";
import {
  ServerTimingCollector,
  isServerTimingAuthorized,
} from "$lib/server/serverTiming";

const CACHE_HEADERS = {
  "Cache-Control": "public, max-age=60, s-maxage=180, stale-while-revalidate=600",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Module-level lazy singleton: avoids the ~400ms+ cold `@xenova/transformers` import
// on non-search `/` browse requests and resets on rejection so transient errors never poison the instance.
let extractorPromise: Promise<any> | null = null;
function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = import("@xenova/transformers")
      .then(({ pipeline }) =>
        pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2"),
      )
      .catch((err) => {
        extractorPromise = null;
        throw err;
      });
  }
  return extractorPromise;
}

async function resolveApproxTotal(type: string): Promise<number> {
  const cached = getCachedMemeStats();
  if (cached) {
    return type === "photo" ? cached.photo : cached.video;
  }
  try {
    const [{ count: photoCount }, { count: videoCount }] = await Promise.all([
      supabase
        .from("memes")
        .select("id", { count: "exact", head: true })
        .eq("type", "photo"),
      supabase
        .from("memes")
        .select("id", { count: "exact", head: true })
        .eq("type", "video"),
    ]);
    const stats = {
      photo: photoCount || 4235,
      video: videoCount || 663,
    };
    setCachedMemeStats(stats);
    return type === "photo" ? stats.photo : stats.video;
  } catch {
    return type === "photo" ? 4235 : 663;
  }
}

export async function GET({
  url,
  cookies,
}: {
  url: URL;
  cookies?: { get(name: string): string | undefined };
}) {
  const timing = new ServerTimingCollector(
    isServerTimingAuthorized(cookies, privateEnv.ADMIN_PASSWORD),
  );
  const searchParam = url.searchParams.get("search");
  const search = searchParam ? searchParam.trim() : "";
  const type = url.searchParams.get("type") || "photo";
  const sort = url.searchParams.get("sort") || "random";
  const limit = Math.min(
    100,
    Math.max(1, parseInt(url.searchParams.get("limit") || "30", 10)),
  );
  const offset = Math.max(0, parseInt(url.searchParams.get("offset") || "0", 10));
  const afterIdRaw = (url.searchParams.get("afterId") || "").trim();

  const seed = parseInt(url.searchParams.get("seed") || `${Date.now()}`, 10);

  // ==================== NO SEARCH ====================
  if (!search) {
    // Keyset pagination by UUID primary key for bulk exports (O(N) scan, zero offset drift, bypasses LRU cache)
    if (sort === "id_asc") {
      if (afterIdRaw && !UUID_RE.test(afterIdRaw)) {
        return json(
          { error: "Invalid afterId cursor" },
          { status: 400, headers: timing.applyHeaders() },
        );
      }

      let keysetQuery = supabase
        .from("memes_with_scores")
        .select(MEME_PUBLIC_COLUMNS)
        .eq("type", type);

      if (afterIdRaw) {
        keysetQuery = keysetQuery.gt("id", afterIdRaw);
      }

      keysetQuery = keysetQuery.order("id", { ascending: true }).limit(limit);

      const { data, error } = await timing.timeAsync(
        "db",
        async () => await keysetQuery,
      );
      if (error) {
        return json(
          { error: error.message },
          { status: 500, headers: timing.applyHeaders() },
        );
      }

      return json(data || [], {
        headers: timing.applyHeaders({
          "Cache-Control": "no-cache, no-store, must-revalidate",
        }),
      });
    }

    // NEVER select `*` on `memes_with_scores` because `embedding` (vector(384)) is 4,690 bytes per row (90% of row size!)
    let query = supabase
      .from("memes_with_scores")
      .select(MEME_PUBLIC_COLUMNS)
      .eq("type", type);

    if (sort === "random") {
      const approxTotal = await resolveApproxTotal(type);
      const P = Math.max(1, Math.ceil(approxTotal / limit));
      const pageIndex = Math.floor(offset / limit);

      // Stop cleanly at end of catalog instead of wrapping infinitely
      if (pageIndex >= P) {
        return json([], {
          headers: timing.applyHeaders({
            "Cache-Control": "no-cache, no-store, must-revalidate",
          }),
        });
      }

      function gcd(x: number, y: number): number {
        return y === 0 ? x : gcd(y, x % y);
      }
      let a = (Math.abs(seed) % Math.max(1, P - 1)) + 1;
      while (gcd(a, P) !== 1) {
        a = (a + 1) % P;
        if (a === 0) a = 1;
      }
      const c = (Math.abs(seed) * 31 + 17) % P;
      const targetPage = (a * pageIndex + c) % P;
      const targetOffset = targetPage * limit;

      const cacheKey = `memes:${type}:random_page:${targetOffset}:${limit}`;
      let pageRows = limit > 1 ? getCachedMemeQuery(cacheKey) : null;

      if (!pageRows) {
        query = query
          .order("id", { ascending: false })
          .range(targetOffset, targetOffset + limit - 1);

        const { data, error } = await timing.timeAsync(
          "db",
          async () => await query,
        );
        if (error) {
          return json(
            { error: error.message },
            { status: 500, headers: timing.applyHeaders() },
          );
        }
        pageRows = data || [];
        if (limit > 1) {
          setCachedMemeQuery(cacheKey, pageRows);
        }
      } else {
        timing.mark("cache", 0, "hit");
      }

      const shuffled = [...pageRows];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }

      return json(shuffled, {
        headers: timing.applyHeaders({
          "Cache-Control": "no-cache, no-store, must-revalidate",
        }),
      });
    }

    const sortedCacheKey = `memes:${type}:${sort}:${offset}:${limit}`;
    const cachedSorted = limit > 1 ? getCachedMemeQuery(sortedCacheKey) : null;
    if (cachedSorted) {
      timing.mark("cache", 0, "hit");
      return json(cachedSorted, { headers: timing.applyHeaders(CACHE_HEADERS) });
    }

    if (sort === "popular") {
      query = query.order("score", { ascending: false });
    } else if (sort === "newest") {
      query = query.order("created_at", { ascending: false });
    } else if (sort === "oldest") {
      query = query.order("created_at", { ascending: true });
    }

    query = query
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);

    const { data, error } = await timing.timeAsync("db", async () => await query);
    if (error) {
      return json(
        { error: error.message },
        { status: 500, headers: timing.applyHeaders() },
      );
    }

    if (limit > 1) {
      setCachedMemeQuery(sortedCacheKey, data || []);
    }
    return json(data, { headers: timing.applyHeaders(CACHE_HEADERS) });
  }

  // ==================== SEARCH ====================
  try {
    const searchCacheKey = `memes:search:${type}:${search.toLowerCase()}`;
    let uniqueResults = getCachedMemeQuery(searchCacheKey);
    let semanticDegraded = false;

    if (!uniqueResults) {
      // Run bounded keyword/tag search and semantic ONNX+RPC search in parallel
      const keywordPromise = timing.timeAsync("kw", async () => {
        const { data, error } = await supabase
          .from("memes_with_scores")
          .select(MEME_PUBLIC_COLUMNS)
          .eq("type", type)
          .contains("tags", [search.toLowerCase()])
          .order("score", { ascending: false })
          .limit(100);
        if (error) throw error;
        return data || [];
      });

      const runSemantic = type === "photo" && search.length >= 2;
      const semanticPromise = runSemantic
        ? (async () => {
            const queryEmbedding = await timing.timeAsync("onnx", async () => {
              const extractor = await getExtractor();
              const output = await extractor(search, {
                pooling: "mean",
                normalize: true,
              });
              return Array.from(output.data);
            });

            const semanticMatches = await timing.timeAsync("rpc", async () => {
              // B3-sql: Prefer match_memes_v2 (drops 4,698 B vector(384) wire payload, recall-safe 2x oversample)
              const { data: v2Data, error: v2Err } = await supabase.rpc(
                "match_memes_v2",
                {
                  query_embedding: queryEmbedding,
                  match_threshold: 0.15,
                  match_count: 100,
                  filter_type: type,
                },
              );
              if (!v2Err && Array.isArray(v2Data)) {
                return v2Data;
              }
              const missingV2 =
                v2Err &&
                (String(v2Err.code || "") === "42883" ||
                  String(v2Err.code || "") === "PGRST202" ||
                  /match_memes_v2/i.test(String(v2Err.message || "")));
              if (!missingV2 && v2Err) {
                throw v2Err;
              }
              const { data: legacyData, error: legacyErr } = await supabase.rpc(
                "match_memes",
                {
                  query_embedding: queryEmbedding,
                  match_threshold: 0.15,
                  match_count: 100,
                },
              );
              if (legacyErr) throw legacyErr;
              return (legacyData || [])
                .filter((m: any) => m.type === type)
                .map(({ embedding, ...rest }: any) => rest);
            });
            return semanticMatches;
          })()
        : Promise.resolve([] as any[]);

      const [kwRes, semRes] = await Promise.allSettled([
        keywordPromise,
        semanticPromise,
      ]);

      if (kwRes.status === "rejected" && semRes.status === "rejected") {
        throw semRes.reason || kwRes.reason;
      }

      const keywordMatches = kwRes.status === "fulfilled" ? kwRes.value : [];
      let semanticMatches: any[] = [];
      if (semRes.status === "fulfilled") {
        semanticMatches = semRes.value;
      } else {
        semanticDegraded = true;
      }

      const combined = [...keywordMatches, ...semanticMatches];
      uniqueResults = Array.from(
        new Map(combined.map((item) => [item.id, item])).values(),
      );

      // Never cache a degraded search result when semantic or keyword transiently failed
      if (!semanticDegraded && kwRes.status === "fulfilled") {
        setCachedMemeQuery(searchCacheKey, uniqueResults);
      }
    } else {
      timing.mark("cache", 0, "hit");
    }

    // Apply pagination
    const responseHeaders = semanticDegraded
      ? { "Cache-Control": "no-cache, no-store, must-revalidate" }
      : CACHE_HEADERS;
    return json(uniqueResults.slice(offset, offset + limit), {
      headers: timing.applyHeaders(responseHeaders),
    });
  } catch (err: any) {
    return json(
      { error: err.message },
      { status: 500, headers: timing.applyHeaders() },
    );
  }
}
