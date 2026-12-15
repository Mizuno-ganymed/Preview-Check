// ESLint flat config
//
// このプロジェクトは NAS 上にあり node_modules を置けないため、
// 外部パッケージを import しない自己完結の設定にしてある。
// ESLint 本体はグローバルに入っており、VS Code 側は
// .vscode/settings.json の eslint.nodePath から解決する。

const browserGlobals = {
  window: 'readonly',
  document: 'readonly',
  console: 'readonly',
  performance: 'readonly',
  requestAnimationFrame: 'readonly',
  cancelAnimationFrame: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  fetch: 'readonly',
  URL: 'readonly',
  Blob: 'readonly',
  File: 'readonly',
  FileReader: 'readonly',
  Image: 'readonly',
  Event: 'readonly',
  CustomEvent: 'readonly',
  ResizeObserver: 'readonly',
  devicePixelRatio: 'readonly',
  alert: 'readonly',
  getComputedStyle: 'readonly',
  location: 'readonly',
  URLSearchParams: 'readonly', VideoEncoder: 'readonly', VideoFrame: 'readonly',
  localStorage: 'readonly',
  Node: 'readonly',
  MediaRecorder: 'readonly',
  navigator: 'readonly',
  PointerEvent: 'readonly',
  KeyboardEvent: 'readonly',
  MouseEvent: 'readonly',
  WebGLRenderingContext: 'readonly',
  WebGL2RenderingContext: 'readonly',
};

const nodeGlobals = {
  require: 'readonly',
  module: 'writable',
  exports: 'writable',
  process: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  console: 'readonly',
  Buffer: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  Response: 'readonly',
  fetch: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',
  structuredClone: 'readonly',
};

const commonRules = {
  'no-undef': 'error',
  'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
  'no-empty': ['error', { allowEmptyCatch: true }],
  'no-const-assign': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-unreachable': 'error',
  'no-fallthrough': 'error',
  'valid-typeof': 'error',
  eqeqeq: ['warn', 'smart'],
  'prefer-const': 'warn',
};

export default [
  { ignores: ['vendor/**', 'dist/**', 'node_modules/**'] },

  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: browserGlobals,
    },
    rules: commonRules,
  },

  {
    files: ['electron/**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: nodeGlobals,
    },
    rules: commonRules,
  },
];
