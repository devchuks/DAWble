/**
 * DAWble's icon: four upright steps (FL's step buttons) in the first four channel colours, on a
 * dark rounded tile. The same drawing is the browser tab icon (public/favicon.svg, fixed colours);
 * here the colours follow the theme.
 */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="15" fill="var(--n1)" />
      <rect x="10" y="16" width="9" height="34" rx="3" fill="var(--ch-0)" />
      <rect x="22.5" y="26" width="9" height="24" rx="3" fill="var(--ch-1)" />
      <rect x="35" y="12" width="9" height="38" rx="3" fill="var(--ch-2)" />
      <rect x="47.5" y="22" width="9" height="28" rx="3" fill="var(--ch-3)" />
    </svg>
  );
}
