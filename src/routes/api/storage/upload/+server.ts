// src/routes/api/storage/upload/+server.ts
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { createClient } from '@supabase/supabase-js';

const ALLOWED_BUCKETS = new Set(['space-backgrounds', 'museum-art']);
const ALLOWED_MIME_TYPES = new Set(['image/webp', 'image/png', 'image/jpeg']);
const MAX_UPLOAD_BYTES = 512 * 1024; // 512 KB

function detectImageMime(buffer: Buffer): 'image/webp' | 'image/png' | 'image/jpeg' | null {
    if (buffer.length >= 12) {
        // WebP: RIFF????WEBP
        if (
            buffer[0] === 0x52 &&
            buffer[1] === 0x49 &&
            buffer[2] === 0x46 &&
            buffer[3] === 0x46 &&
            buffer[8] === 0x57 &&
            buffer[9] === 0x45 &&
            buffer[10] === 0x42 &&
            buffer[11] === 0x50
        ) {
            return 'image/webp';
        }
    }
    if (buffer.length >= 8) {
        // PNG: 89 50 4E 47 0D 0A 1A 0A
        if (
            buffer[0] === 0x89 &&
            buffer[1] === 0x50 &&
            buffer[2] === 0x4e &&
            buffer[3] === 0x47 &&
            buffer[4] === 0x0d &&
            buffer[5] === 0x0a &&
            buffer[6] === 0x1a &&
            buffer[7] === 0x0a
        ) {
            return 'image/png';
        }
    }
    if (buffer.length >= 3) {
        // JPEG: FF D8 FF
        if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
            return 'image/jpeg';
        }
    }
    return null;
}

function extensionForMime(mime: 'image/webp' | 'image/png' | 'image/jpeg'): string {
    if (mime === 'image/webp') return 'webp';
    if (mime === 'image/png') return 'png';
    return 'jpg';
}

export const POST: RequestHandler = async ({ request }) => {
    try {
        // 1. Require verified Supabase Bearer JWT
        const authHeader = request.headers.get('authorization') || '';
        const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
        const accessToken = match?.[1]?.trim() || '';
        if (!accessToken) {
            return json({ ok: false, error: 'Authentication required' }, { status: 401 });
        }

        const supabaseUrl = env.PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
        const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;

        if (!supabaseUrl || !serviceRoleKey) {
            return json({ ok: false, error: 'Storage server not configured' }, { status: 500 });
        }

        const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
            auth: { autoRefreshToken: false, persistSession: false }
        });

        const { data: userRes, error: authErr } = await supabaseAdmin.auth.getUser(accessToken);
        if (authErr || !userRes?.user?.id) {
            return json({ ok: false, error: 'Invalid or expired session token' }, { status: 401 });
        }
        const userId = userRes.user.id;

        // 2. Validate form data & bucket allowlist
        const formData = await request.formData();
        const file = formData.get('file');
        const rawBucket = String(formData.get('bucket') || 'space-backgrounds').trim();
        const customPath = formData.get('path');

        if (!ALLOWED_BUCKETS.has(rawBucket)) {
            return json({ ok: false, error: 'Bucket not allowed' }, { status: 400 });
        }

        if (!(file instanceof Blob)) {
            return json({ ok: false, error: 'No file provided' }, { status: 400 });
        }

        if (file.size <= 0) {
            return json({ ok: false, error: 'Empty file' }, { status: 400 });
        }

        if (file.size > MAX_UPLOAD_BYTES) {
            return json({ ok: false, error: 'File exceeds 512 KB upload limit' }, { status: 413 });
        }

        const declaredMime = (file.type || '').toLowerCase();
        if (declaredMime && !ALLOWED_MIME_TYPES.has(declaredMime)) {
            return json({ ok: false, error: 'Unsupported MIME type' }, { status: 400 });
        }

        // 3. Verify image magic bytes and enforce safe extension + user-prefixed path
        const buffer = Buffer.from(await file.arrayBuffer());
        const detectedMime = detectImageMime(buffer);
        if (!detectedMime || !ALLOWED_MIME_TYPES.has(detectedMime)) {
            return json({ ok: false, error: 'File content is not a valid WebP, PNG, or JPEG image' }, { status: 400 });
        }

        const ext = extensionForMime(detectedMime);
        const rawBase =
            typeof customPath === 'string' && customPath.trim().length > 0
                ? customPath.split('/').pop() || ''
                : '';
        const stem = rawBase
            .replace(/\.[^.]+$/, '')
            .replace(/[^a-zA-Z0-9._-]/g, '')
            .replace(/^\.+/, '')
            .slice(0, 64);
        const safeFileName = `${stem || `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`}.${ext}`;
        const objectPath = `${userId}/${safeFileName}`;

        const { error: uploadError } = await supabaseAdmin.storage
            .from(rawBucket)
            .upload(objectPath, buffer, {
                contentType: detectedMime,
                upsert: true
            });

        if (uploadError) {
            console.error('Upload error:', uploadError);
            return json({ ok: false, error: uploadError.message }, { status: 500 });
        }

        const { data: pubData } = supabaseAdmin.storage.from(rawBucket).getPublicUrl(objectPath);

        return json({
            ok: true,
            path: objectPath,
            publicUrl: pubData?.publicUrl || ''
        });
    } catch (err: any) {
        console.error('Storage upload route error:', err);
        return json({ ok: false, error: err?.message || 'Upload failed' }, { status: 500 });
    }
};
