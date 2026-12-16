// Operation IDs for Live, Play, the Assistant and Jobs (build 5, §5.1–5.7).
// The drawer has Lumiverse's UUID helper. The web app, separately loaded widget
// and older hosts need a v4 generator that also works over plain HTTP.

let hostV4: (() => string) | undefined;

export function useHostUuid(v4: (() => string) | undefined): () => void {
  hostV4 = v4;
  return () => {
    if (hostV4 === v4) hostV4 = undefined;
  };
}

export function uuidV4(): string {
  if (hostV4) return hostV4();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
