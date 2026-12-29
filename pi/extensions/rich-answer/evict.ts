// pi-tui 는 화면 밖 그림을 16장·32MB 까지 터미널에 남긴다. Rex 는 새 기기가 붙을 때 남은 그림까지 보내므로 폰의 첫 로딩이 느려진다.
// 화면 밖 그림을 적게 남기고, 그림을 그리지 않는 좁은 창에서는 모두 지운다. 지운 그림은 다시 보일 때 pi-tui 가 새로 보낸다.
import { NARROW_COLS } from "./media.ts";

export const KEEP_BYTES = 1024 * 1024;

type Uploads = Map<number, { transmissionBytes: number }>;
type Prepared = { lines: string[]; evictedImageDeletion: string };
type Screen = { uploadedKittyImages?: Uploads; terminal: { columns: number } };
type Prepare = (this: Screen, screen: string[]) => Prepared;

/** 화면 밖 그림을 오래된 것부터 지워 budget 바이트 안에 맞춘다. 지운 번호를 돌려준다. */
export function evict(uploads: Uploads, screen: string[], budget: number): number[] {
  const visible = new Set(screen.flatMap((line) => [...line.matchAll(/\x1b_G[^;\x1b]*?\bi=(\d+)/g)].map((m) => Number(m[1]))));
  const hidden = [...uploads].filter(([id]) => !visible.has(id));
  let bytes = hidden.reduce((sum, [, image]) => sum + image.transmissionBytes, 0);
  const gone: number[] = [];
  for (const [id, image] of hidden) {
    if (bytes <= budget) break;
    uploads.delete(id);
    bytes -= image.transmissionBytes;
    gone.push(id);
  }
  return gone;
}

const ORIGINAL = Symbol.for("dotagents.rich-answer.prepareKittyScreen");

/** TuiAltScreen 의 원형에 건다. /reload 로 다시 불려도 원래 함수 위에 한 번만 건다. */
export function patchEviction(proto: object, deleteImage: (id: number) => string) {
  const p = proto as { prepareKittyScreen?: Prepare; [ORIGINAL]?: Prepare };
  const native = p[ORIGINAL] ?? p.prepareKittyScreen;
  if (!native) return;
  p[ORIGINAL] = native;
  p.prepareKittyScreen = function (screen) {
    const out = native.call(this, screen);
    if (!this.uploadedKittyImages) return out;
    const gone = evict(this.uploadedKittyImages, screen, this.terminal.columns < NARROW_COLS ? 0 : KEEP_BYTES);
    return { ...out, evictedImageDeletion: out.evictedImageDeletion + gone.map(deleteImage).join("") };
  };
}
