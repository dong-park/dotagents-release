import React from "react";
import { Composition, Series, staticFile } from "remotion";
import { Audio } from "@remotion/media";
import { loadFont } from "@remotion/fonts";
import timing from "./timing.json";
import { FPS, sceneFrames } from "./kit";
import { SCENES } from "./scenes";

loadFont({ family: "SUIT", url: staticFile("SUIT-Variable.woff2"), weight: "100 900" });

const TOTAL_FRAMES = timing.reduce((a, t) => a + sceneFrames(t), 0);

export const Shorts: React.FC = () => (
  <Series>
    {timing.map((t, i) => {
      const Scene = SCENES[t.id];
      if (!Scene) throw new Error(`scenes.tsx 에 장면 ${t.id} 가 없다`);
      return (
        <Series.Sequence key={t.id} name={t.id} durationInFrames={sceneFrames(t)}>
          <Scene index={i} />
          <Audio src={staticFile(`audio/${t.id}.mp3`)} />
        </Series.Sequence>
      );
    })}
  </Series>
);

export const MyComposition = () => (
  <Composition id="Shorts" component={Shorts} durationInFrames={TOTAL_FRAMES} fps={FPS} width={1080} height={1920} />
);
