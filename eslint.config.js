export default [
  {
    ignores: ['build/**', 'node_modules/**', '.visual/**', 'dist/**', 'test-results/**', 'playwright-report/**'],
  },
  {
    files: ['src/**/*.js', 'src/**/*.mjs', 'scripts/**/*.mjs', 'test/**/*.mjs', 'test/**/*.js', 'e2e/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2025, // import attributes (`import x from './y.json' with { type: 'json' }`)
      sourceType: 'module',
      globals: {
        window: 'readonly', document: 'readonly', navigator: 'readonly',
        console: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly',
        setInterval: 'readonly', clearInterval: 'readonly', requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly', getComputedStyle: 'readonly', localStorage: 'readonly',
        location: 'readonly', history: 'readonly', File: 'readonly', FileList: 'readonly',
        DataTransfer: 'readonly', DragEvent: 'readonly', ClipboardEvent: 'readonly',
        KeyboardEvent: 'readonly', PointerEvent: 'readonly', MouseEvent: 'readonly',
        Event: 'readonly', CustomEvent: 'readonly', URL: 'readonly', Blob: 'readonly',
        FileReader: 'readonly', fetch: 'readonly', performance: 'readonly', Image: 'readonly',
        AbortController: 'readonly', DOMException: 'readonly', HTMLVideoElement: 'readonly',
        HTMLElement: 'readonly', ResizeObserver: 'readonly', MutationObserver: 'readonly',
        IntersectionObserver: 'readonly', crypto: 'readonly', structuredClone: 'readonly',
        queueMicrotask: 'readonly', CSS: 'readonly', getSelection: 'readonly',
        confirm: 'readonly', prompt: 'readonly', alert: 'readonly', Range: 'readonly',
        DOMParser: 'readonly', XMLSerializer: 'readonly', Path2D: 'readonly', ImageData: 'readonly',
        screen: 'readonly', innerWidth: 'readonly', innerHeight: 'readonly', devicePixelRatio: 'readonly',
        Node: 'readonly', NodeFilter: 'readonly', TextDecoder: 'readonly', TextEncoder: 'readonly', matchMedia: 'readonly', HTMLIFrameElement: 'readonly',
        WebSocket: 'readonly',
        process: 'readonly',
        // Browser globals used inside page.evaluate callbacks (which run in the page).
        atob: 'readonly', btoa: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      'no-undef': 'error',
    },
  },
];
