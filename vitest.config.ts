import path from 'path';
import ts from 'typescript';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * esbuild (Vitest's default transformer) cannot emit decorator metadata, and
 * TypeORM infers column types from `design:type` wherever an entity omits
 * `type:`. Upstream's entities rely on that heavily, so run any server file
 * that uses decorators through tsc's transpiler first. Everything else keeps
 * the fast esbuild path.
 */
const decoratorMetadata = (): Plugin => ({
  name: 'seerr:ts-decorator-metadata',
  enforce: 'pre',
  transform(code, id) {
    if (!/[\\/]server[\\/].*\.ts$/.test(id) || !/^\s*@\w+\(/m.test(code)) {
      return null;
    }
    const out = ts.transpileModule(code, {
      fileName: id,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        useDefineForClassFields: false,
        sourceMap: true,
      },
    });
    return { code: out.outputText, map: out.sourceMapText };
  },
});

export default defineConfig({
  plugins: [decoratorMetadata()],
  test: {
    globals: true,
    environment: 'node',
    include: ['server/**/*.test.ts'],
    setupFiles: ['server/test/setup.ts'],
  },
  resolve: {
    alias: {
      // upstream's tests use node:test; run them unmodified (see nodeTestCompat)
      'node:test': path.resolve(__dirname, 'server/test/nodeTestCompat.ts'),
      '@server': path.resolve(__dirname, 'server'),
      '@app': path.resolve(__dirname, 'src'),
    },
  },
});
