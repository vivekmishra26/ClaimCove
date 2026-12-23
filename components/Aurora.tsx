/** Slow animated aurora blob layer. Glass surfaces need something behind them. */
export function Aurora() {
  return (
    <div className="cc-aurora" aria-hidden="true">
      <div className="cc-blob cc-blob-1" />
      <div className="cc-blob cc-blob-2" />
      <div className="cc-blob cc-blob-3" />
    </div>
  );
}
