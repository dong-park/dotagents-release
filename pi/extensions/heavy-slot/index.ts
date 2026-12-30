// 무거운 명령(시험, 타입 검사, 번들, 빌드)을 맥 전체에서 동시에 2개까지만 돌린다. 나머지는 차례를 기다린다.
// bin/ 의 node·xcodebuild 를 PATH 맨 앞에 놓는다. 개수는 HEAVY_SLOTS 로 바꾼다. 0 이면 끈다.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "bin");

export default function () {
  process.env.PATH = [BIN, ...(process.env.PATH ?? "").split(":").filter((p) => p && p !== BIN)].join(":");
}
