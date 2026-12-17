import { VideoSource } from "./mobject/types/video.js";
import { VideoLibrary } from "./utils/decode.js";
VideoSource.library_factory ??= () => new VideoLibrary();
export { VideoSource };
export { play_sound } from "./assets.js";
export * from "./scene/scene-file-writer.js";
export {
  VideoLibrary,
  readVideo,
  openVideo,
  type VideoSpoolOptions,
} from "./utils/decode.js";
