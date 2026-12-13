import { definePlugin } from "nitro";
import { startCloseCapture } from "../../src/lib/research/prediction.server";

export default definePlugin(() => {
  startCloseCapture();
});
