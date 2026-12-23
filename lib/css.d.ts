/**
 * Vite `?inline` CSS imports return the compiled CSS as a string.
 * The in-page card uses this so its styles live inside the JS bundle and load
 * through the shadow root without web-accessible-resource files.
 */
declare module '*.css?inline' {
  const css: string;
  export default css;
}
