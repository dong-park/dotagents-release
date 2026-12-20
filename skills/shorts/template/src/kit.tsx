import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
  Easing,
} from "remotion";
import timing from "./timing.json";

export const C = {
  bg: "#f5f3ee",
  ink: "#1d1c19",
  mut: "#8a877e",
  green: "#0b6b44",
  brand: "#0b4a2f",
  red: "#d93a40",
  navy: "#1f3b57",
  yellow: "#f0c36d",
  line: "#eceae4",
};

export const FPS = 30;
export type SceneTiming = (typeof timing)[number];
export const sceneFrames = (t: SceneTiming) => Math.ceil(t.duration * FPS);
export const getTiming = (id: string) => {
  const t = timing.find((x) => x.id === id);
  if (!t) throw new Error(`no timing for ${id}`);
  return t;
};

/** 장면 안에서 n번째 내레이션 줄이 시작하는 프레임 */
export const useAt = (id: string) => {
  const t = getTiming(id);
  return (line: number, plusSec = 0) =>
    Math.round((t.lines[Math.min(line, t.lines.length - 1)].start + plusSec) * FPS);
};

export const useIn = (at: number, dur = 12) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame: frame - at, fps, config: { damping: 15, stiffness: 220 }, durationInFrames: dur });
};

export const Appear: React.FC<{
  at: number;
  from?: "up" | "left" | "right" | "pop";
  children: React.ReactNode;
  style?: React.CSSProperties;
}> = ({ at, from = "up", children, style }) => {
  const p = useIn(at);
  const tr =
    from === "up"
      ? `translateY(${(1 - p) * 60}px)`
      : from === "left"
        ? `translateX(${(p - 1) * 120}px)`
        : from === "right"
          ? `translateX(${(1 - p) * 120}px)`
          : `scale(${0.6 + 0.4 * p})`;
  return <div style={{ opacity: p, transform: tr, ...style }}>{children}</div>;
};

export const Count: React.FC<{
  from: number;
  to: number;
  start: number;
  dur?: number;
  suffix?: string;
  style?: React.CSSProperties;
}> = ({ from, to, start, dur = 16, suffix = "", style }) => {
  const frame = useCurrentFrame();
  const v = interpolate(frame, [start, start + dur], [from, to], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const n = Math.round(v);
  return (
    <span style={{ fontVariantNumeric: "tabular-nums", ...style }}>
      {n < 0 ? "−" : ""}
      {Math.abs(n).toLocaleString("ko-KR")}
      {suffix}
    </span>
  );
};

export const Card: React.FC<{ children: React.ReactNode; style?: React.CSSProperties }> = ({
  children,
  style,
}) => (
  <div
    style={{
      background: "#fff",
      borderRadius: 32,
      padding: "34px 40px",
      boxShadow: "0 6px 24px rgba(0,0,0,.08)",
      fontSize: 44,
      lineHeight: 1.45,
      ...style,
    }}
  >
    {children}
  </div>
);

export const Row: React.FC<{
  l: React.ReactNode;
  r: React.ReactNode;
  first?: boolean;
  style?: React.CSSProperties;
}> = ({ l, r, first, style }) => (
  <div
    style={{
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      padding: "14px 0",
      borderTop: first ? "none" : `2px solid ${C.line}`,
      ...style,
    }}
  >
    <span>{l}</span>
    <span style={{ fontWeight: 700 }}>{r}</span>
  </div>
);

export const Pill: React.FC<{ kind: "as" | "to" | "mock"; children: React.ReactNode }> = ({
  kind,
  children,
}) => {
  const s =
    kind === "as"
      ? { background: "#fde8e8", color: "#c92a2a" }
      : kind === "to"
        ? { background: "#e6f4ea", color: C.green }
        : { background: "#e4e1d8", color: "#3d3b35" };
  return (
    <span
      style={{
        ...s,
        borderRadius: 999,
        padding: "8px 24px",
        fontSize: 34,
        fontWeight: 800,
        display: "inline-block",
      }}
    >
      {children}
    </span>
  );
};

/** 선이 왼쪽에서 오른쪽으로 그어지는 취소선 */
export const Strike: React.FC<{ at: number; children: React.ReactNode; color?: string }> = ({
  at,
  children,
  color = C.red,
}) => {
  const frame = useCurrentFrame();
  const w = interpolate(frame, [at, at + 7], [0, 100], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return (
    <span style={{ position: "relative", display: "inline-block" }}>
      <span style={{ opacity: interpolate(w, [0, 100], [1, 0.45]) }}>{children}</span>
      <span
        style={{
          position: "absolute",
          left: 0,
          top: "52%",
          height: 7,
          width: `${w}%`,
          background: color,
          borderRadius: 4,
        }}
      />
    </span>
  );
};

export const Shake: React.FC<{ at: number; children: React.ReactNode }> = ({ at, children }) => {
  const frame = useCurrentFrame();
  const t = frame - at;
  const x = t >= 0 && t < 14 ? Math.sin(t * 2) * (14 - t) * 1.4 : 0;
  return <span style={{ display: "inline-block", transform: `translateX(${x}px)` }}>{children}</span>;
};

export const Highlight: React.FC<{ at: number; children: React.ReactNode; color?: string }> = ({
  at,
  children,
  color = "rgba(240,195,109,.55)",
}) => {
  const frame = useCurrentFrame();
  const w = interpolate(frame, [at, at + 8], [0, 100], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return (
    <span
      style={{
        backgroundImage: `linear-gradient(${color}, ${color})`,
        backgroundSize: `${w}% 42%`,
        backgroundPosition: "0 88%",
        backgroundRepeat: "no-repeat",
      }}
    >
      {children}
    </span>
  );
};

/** 장면 뼈대: 위 진행 막대·꼬리표, 제목, 본문, 아래 자막 */
export const Frame: React.FC<{
  id: string;
  index: number;
  total?: number;
  tag?: React.ReactNode;
  title: React.ReactNode;
  children: React.ReactNode;
  mock?: boolean;
}> = ({ id, index, total = timing.length, tag, title, children, mock = true }) => {
  const frame = useCurrentFrame();
  const t = getTiming(id);
  const sec = frame / FPS;
  const cur = [...t.lines].reverse().find((l) => sec >= l.start - 0.05) ?? t.lines[0];
  const curIdx = t.lines.indexOf(cur);
  const capIn = interpolate(sec, [cur.start - 0.05, cur.start + 0.08], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const fadeIn = interpolate(frame, [0, 4], [0, 1], { extrapolateRight: "clamp" });
  const titleP = useIn(0, 10);
  const enter = useIn(0, 8);
  return (
    <AbsoluteFill style={{ background: C.bg, fontFamily: "SUIT", color: C.ink, opacity: fadeIn, transform: `translateX(${(1 - enter) * 90}px) scale(${0.97 + 0.03 * enter})` }}>
      {/* 진행 막대 */}
      <div style={{ position: "absolute", top: 70, left: 80, right: 80, display: "flex", gap: 10 }}>
        {Array.from({ length: total }).map((_, i) => (
          <div
            key={i}
            style={{
              flex: 1,
              height: 10,
              borderRadius: 5,
              background: i < index ? C.brand : i === index ? C.green : "#dcd9d0",
              opacity: i === index ? 0.6 + 0.4 * Math.abs(Math.sin(frame / 12)) : 1,
            }}
          />
        ))}
      </div>
      <div
        style={{
          position: "absolute",
          top: 120,
          left: 80,
          right: 80,
          display: "flex",
          justifyContent: "flex-end",
          gap: 14,
        }}
      >
        {tag}
        {mock ? <Pill kind="mock">예시 숫자</Pill> : null}
      </div>
      <div
        style={{
          position: "absolute",
          top: 210,
          left: 80,
          right: 80,
          fontSize: 92,
          fontWeight: 850,
          lineHeight: 1.18,
          letterSpacing: -2,
          opacity: titleP,
          transform: `translateY(${(1 - titleP) * 40}px)`,
        }}
      >
        {title}
      </div>
      <div
        style={{
          position: "absolute",
          top: 470,
          left: 80,
          right: 80,
          display: "flex",
          flexDirection: "column",
          gap: 30,
        }}
      >
        {children}
      </div>
      {/* 자막 */}
      <div
        style={{
          position: "absolute",
          left: 60,
          right: 60,
          bottom: 130,
          minHeight: 200,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <div
          key={curIdx}
          style={{
            background: "rgba(22,22,20,.9)",
            color: "#fff",
            borderRadius: 30,
            padding: "28px 40px",
            fontSize: 50,
            fontWeight: 700,
            lineHeight: 1.4,
            textAlign: "center",
            wordBreak: "keep-all",
            textWrap: "balance",
            opacity: capIn,
            transform: `translateY(${(1 - capIn) * 20}px)`,
          }}
        >
          {cur.text}
        </div>
      </div>
    </AbsoluteFill>
  );
};
