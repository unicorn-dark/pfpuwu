import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: {
        alias: {
            $lib: path.resolve(__dirname, 'src/lib'),
            '$env/static/public': path.resolve(__dirname, 'src/lib/__tests__/__mocks__/envStaticPublic.ts')
        }
    },
    test: {
        environment: 'node',
        include: ['src/lib/__tests__/**/*.test.ts']
    }
});
