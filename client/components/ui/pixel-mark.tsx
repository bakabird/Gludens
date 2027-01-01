import * as React from "react"

export const pixelMarkStates = ["idle", "reasoning", "recording", "passed", "failed", "waiting"] as const
export type PixelMarkState = (typeof pixelMarkStates)[number]

// The G runs from the D-pad around to the crossbar. The loader chases
// these 12 tiles. At rest they share a single SVG path.
const TILES = [
  "M5 3h1v1h2v3H5V6h1V4H5zM4 7h4v1H4z",
  "M6 0h3v4H6z",
  "M3 0h3v3H1V2h1V1h1z",
  "M0 3h3v1H2v2h1v1h1v1H0z",
  "M0 8h4v3H0z",
  "M0 11h4v1h1v4H3v-1H2v-1H1v-1H0z",
  "M5 13h3v3H5z",
  "M8 13h3v3H8z",
  "M11 12h5v1h-1v1h-1v1h-1v1h-2z",
  "M12 10h4v2h-4z",
  "M12 8h4v2h-4z",
  "M9 8h3v3H9z",
] as const
const BODY = TILES.join("")

type PixelMarkProps = Omit<React.ComponentProps<"svg">, "children"> & {
  size?: number
  /** What the upper action button says about the run. */
  state?: PixelMarkState
  /** A three-pixel tail traces the G. */
  loading?: boolean
  /** The D-pad lights up: a human holds control. */
  filled?: boolean
  /** Play the one-shot assemble on mount. */
  assemble?: boolean
  /** Accessible name. Without it the mark is decorative. */
  label?: string
}

function PixelMark({ size = 22, state = "idle", loading = false, filled = false, assemble = false, label, className, ...props }: PixelMarkProps) {
  const cells = loading || assemble
  return (
    <svg
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      width={size}
      height={size}
      className={className ? `pixel-mark ${className}` : "pixel-mark"}
      data-state={state}
      data-loading={loading || undefined}
      data-filled={filled || undefined}
      data-assemble={assemble || undefined}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      {...props}
    >
      {cells ? TILES.map((d, i) => (
        <path key={d} className="pm-c" style={{ "--i": i } as React.CSSProperties} d={d} />
      )) : <path className="pm-c" d={BODY} />}
      <path className="pm-h" d="M3 3h2v1h1v2H5v1H3V6H2V4h1z" />
      <path className="pm-b" d="M10 4h3v3h-3z" />
      <path className="pm-p" d="M13 0h3v3h-3z" />
    </svg>
  )
}

export { PixelMark }
