// UX-SPEC §2.1–2.2. The eight surface palettes and render-time speaker ink, in sRGB.
import catalog from "../../../data-src/themes/cast-inks.json";

const darkInks=new Map(catalog.swatches.map(s=>[s.light,s.dark]));
export const VOICES = {
  parchment: "Parchment & Ink",
  arcane: "Arcane Slate",
  editorial: "Editorial Paper",
  noir: "Noir Candlelight",
} as const;
export type Voice = keyof typeof VOICES;
export type Mode = "light" | "dark";
export type Ink = "off" | "subtle" | "vivid";

export const TOKENS = [
  "--bg-canvas", "--bg-surface", "--bg-elevated", "--fg-primary", "--fg-muted", "--accent", "--fg-on-accent",
  "--border-control", "--border-subtle", "--tone-pos", "--tone-warn", "--tone-neg", "--tone-info",
] as const;
type Palette = Record<typeof TOKENS[number], string>;
function palette(...colors: string[]): Palette {
  if (colors.length !== TOKENS.length) throw Error("Incomplete surface palette");
  return Object.fromEntries(TOKENS.map((key, i) => [key, colors[i]])) as Palette;
}

export const PALETTES = {
  parchment: {
    light: palette("#F7F3EA", "#EFE9DC", "#FAF7F0", "#1E1A16", "#595046", "#7C3A1D", "#FFFFFF",
      "#877A6B", "#D8CFC0", "#1F5F3A", "#7A4F01", "#9B2226", "#1D4E7A"),
    dark: palette("#181512", "#221D19", "#2C2621", "#F0E9DC", "#B8AC9D", "#E08E63", "#181512",
      "#8C7F70", "#3A322B", "#66C28A", "#E6B34B", "#F07167", "#7AB8EB"),
  },
  arcane: {
    light: palette("#F2F4F8", "#E6EAF2", "#FAFBFD", "#141926", "#4A556E", "#4B3FA6", "#FFFFFF",
      "#77829B", "#CFD6E4", "#176143", "#7A4B00", "#A4243B", "#1D568C"),
    dark: palette("#0F131E", "#171D2E", "#20283E", "#EAEFF9", "#A5B1CC", "#9F94FF", "#0F131E",
      "#7B8AA8", "#2B3550", "#5ED0A0", "#F0B94D", "#F4798B", "#74B9FF"),
  },
  editorial: {
    light: palette("#FFFFFF", "#F5F5F4", "#FFFFFF", "#141413", "#575754", "#1F4E79", "#FFFFFF",
      "#84847E", "#DDDCD8", "#18603B", "#7C4D00", "#A32020", "#1B568A"),
    dark: palette("#121212", "#1B1B1B", "#252525", "#F2F2F0", "#ADADA8", "#7BB7EE", "#121212",
      "#82827C", "#323230", "#66C78E", "#EBB74E", "#F27878", "#7BB7EE"),
  },
  noir: {
    light: palette("#F4F1EC", "#E8E2D8", "#FAF8F4", "#1A1614", "#574E49", "#8C2F39", "#FFFFFF",
      "#847870", "#D5CCC0", "#215D3E", "#7C4B00", "#9E1F28", "#264E70"),
    dark: palette("#121011", "#1B181A", "#252023", "#F0E9E4", "#B4A8A2", "#E07A85", "#121011",
      "#877A7F", "#342E31", "#6AC492", "#E8B44F", "#F0737C", "#82B6E0"),
  },
} satisfies Record<Voice, Record<Mode, Palette>>;

function linear(hex: string) {
  if (!/^#[\da-f]{6}$/i.test(hex)) throw RangeError("Use a six-digit hex color.");
  return [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
}
function luminance(hex: string) {
  const [r, g, b] = linear(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(hexA: string, hexB: string) {
  const a = luminance(hexA), b = luminance(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// OKLab's linear sRGB matrices, with the polar chroma/hue coordinates of OKLCH.
export function toOklch(hex: string) {
  const [r, g, b] = linear(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const axis = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(a, axis), h: Math.atan2(axis, a) };
}
function rgb(L: number, C: number, h: number) {
  const a = Math.cos(h) * C, b = Math.sin(h) * C;
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
export function fromOklch({ L, C, h }: ReturnType<typeof toOklch>) {
  // At a gamut boundary reduce chroma along the same hue ray.
  let lo = 0, hi = C, channels = rgb(L, C, h);
  if (channels.some(v => v < 0 || v > 1)) {
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (rgb(L, mid, h).every(v => v >= 0 && v <= 1)) lo = mid;
      else hi = mid;
    }
    channels = rgb(L, lo, h);
  }
  return "#" + channels.map(v => {
    const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(255 * c).toString(16).padStart(2, "0");
  }).join("").toUpperCase();
}
export function clampSpeakerColorOklch(speakerHex: string, bgCanvasHex: string, minRatio = 4.5) {
  const palette = Object.values(PALETTES).flatMap(voice => [voice.light, voice.dark])
    .find(colors => colors["--bg-canvas"] === bgCanvasHex.toUpperCase());
  const surfaces = palette ? [bgCanvasHex, palette["--bg-surface"], palette["--bg-elevated"]] : [bgCanvasHex];
  const ratio = (hex: string) => Math.min(...surfaces.map(bg => contrastRatio(hex, bg)));
  if (luminance(bgCanvasHex)<.18) speakerHex=darkInks.get(speakerHex.toUpperCase()) ?? speakerHex;
  if (ratio(speakerHex) >= minRatio) return speakerHex;
  const { L, C, h } = toOklch(speakerHex);
  let pass = ratio("#FFFFFF") > ratio("#000000") ? 1 : 0, fail = L;
  let result = pass ? "#FFFFFF" : "#000000";
  if (!(ratio(result) >= minRatio)) throw RangeError("Contrast is unreachable on this canvas.");
  // Test the quantized output at every step, including the last rounding boundary.
  for (let i = 0; i < 18; i++) {
    const mid = (pass + fail) / 2;
    const hex = fromOklch({ L: mid, C, h });
    if (ratio(hex) >= minRatio) {
      pass = mid;
      result = hex;
    } else fail = mid;
  }
  return result;
}
// UX §13.2. Distances use Cartesian OKLab, in hundredths. Polar hue
// differences alone cease to be meaningful near either end of the lightness axis.
type Colour=ReturnType<typeof toOklch>;
export function oklchDeltaE(a:Colour|string,b:Colour|string) {
  const x=typeof a==="string"?toOklch(castInk(a) ?? a):a,y=typeof b==="string"?toOklch(castInk(b) ?? b):b;
  return 100*Math.hypot(x.L-y.L,x.C*Math.cos(x.h)-y.C*Math.cos(y.h),x.C*Math.sin(x.h)-y.C*Math.sin(y.h));
}
export function castInk(value:string|undefined) {
  if (!value) return;
  if (/^#[\da-f]{6}$/i.test(value)) return value;
  const match=/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([-\d.]+)(?:deg)?\s*\)$/i.exec(value);
  if (!match) return;
  const L=Number(match[1])/(match[2]?100:1),C=Number(match[3]),h=Number(match[4])*Math.PI/180;
  if (L>=0 && L<=1 && C>=0 && C<=.5 && Number.isFinite(h)) return fromOklch({L,C,h});
}
const radians=Math.PI/180;
const statusHues=Object.values(PALETTES).flatMap(v=>[v.light,v.dark]).flatMap(p=>
  [p["--tone-neg"],p["--tone-warn"],p["--tone-pos"]].map(hex=>toOklch(hex).h));
function reserved(h:number) {return statusHues.some(s=>Math.cos(h-s)>Math.cos(7*radians));}
export function fallbackCastInk(id:string) {
  let value=0;
  for (let i=0;i<id.length;i++) value=(Math.imul(31,value)+id.charCodeAt(i))>>>0;
  let h=(value%360)*radians;
  while (reserved(h)) h+=137.508*radians;
  return fromOklch({L:.61,C:.22,h});
}
export function allocateCastColorsOklch(ids:readonly string[],existing:ReadonlyMap<string,string>=new Map(),
  onCollision?:(id:string,distance:number)=>void) {
  // The roster has already ranked its speakers. Preserve that order and the
  // same two-mode maximin selection used for persisted seats.
  const colors=new Map<string,string>(),order=[...new Set(ids)];
  const pair=(hex:string)=>[toOklch(hex),toOklch(darkInks.get(hex.toUpperCase()) ?? hex)];
  const distance=(x:Colour[],y:Colour[])=>Math.min(oklchDeltaE(x[0],y[0]),oklchDeltaE(x[1],y[1]));
  const used:Colour[][]=[];
  const nearest=(p:Colour[])=>used.reduce((d,x)=>Math.min(d,distance(x,p)),Infinity);
  for (const id of order) {
    const ink=castInk(existing.get(id));
    if (!ink) continue;
    const p=pair(ink);
    if (onCollision) {
      const d=nearest(p);
      if (d<(used.length<11 ? 15 : 6.2)) onCollision(id,d);
    }
    colors.set(id,ink);
    used.push(p);
  }
  if (colors.size===order.length) return colors;
  const candidate=(ink:string)=>{
    const p=pair(ink);
    return {ink,p,distance:nearest(p)};
  };
  const choices=catalog.swatches.map(({light})=>candidate(light));
  for (const id of order) if (!colors.has(id)) {
    if (choices.length===catalog.swatches.length && !choices.some(c=>c.distance>0)) {
      for (let i=0;i<360;i++) {
        const h=(276+i*137.508)%360;
        if (h>=6 && h<=40 || h>=51 && h<=99 || h>=131 && h<=172) continue;
        for (const L of [.46,.36,.25,.52]) for (const C of [.19,.11,.06]) {
          if (rgb(L,C,h*radians).every(v=>v>=0 && v<=1)) choices.push(candidate(fromOklch({L,C,h:h*radians})));
        }
      }
    }
    const core=choices.slice(0,11).filter(c=>c.distance>=15);
    const best=(core.length ? core : choices).reduce((a,b)=>a.distance>=b.distance?a:b);
    if (best.distance<(used.length<11 ? 15 : 6.2)) onCollision?.(id,best.distance);
    colors.set(id,best.ink);
    used.push(best.p);
    for (const c of choices) c.distance=Math.min(c.distance,distance(c.p,best.p));
  }
  return colors;
}

export function resolveDialogueStyle(speakerHex: string, bgCanvasHex: string, intensity: Ink="vivid") {
  const primary = "var(--fg-primary)";
  const ink = intensity === "off" ? primary : clampSpeakerColorOklch(castInk(speakerHex) ?? fallbackCastInk(speakerHex), bgCanvasHex);
  return { ...(intensity==="vivid" && {fontWeight:480,letterSpacing:"0.005em"}),color: intensity === "vivid" ? ink : primary, borderInlineStartColor: intensity === "subtle" ? ink : "transparent", "--speaker": ink };
}
