import type { MaskBlending } from '../webgl/index';

export type SegmentationBackendInitOptions = {
  /** The canvas the processor renders into, with the WebGL2 context it composites in. */
  canvas: OffscreenCanvas | HTMLCanvasElement;
  /**
   * How the processor will blend the masks. It takes the same mask either way, so a backend only
   * needs this if its model has a better output for one of them.
   */
  maskBlending: MaskBlending;
};

export type SegmentationMask = {
  /** The mask, in the WebGL2 context of the canvas passed to `init`. */
  texture: WebGLTexture;
  /** The mask is 1 for the background and 0 for the person, instead of the other way around. */
  isBackground?: boolean;
};

/**
 * Finishes the segmentation of a frame. The mask is used before this returns, so its texture only
 * needs to stay valid for the duration of the call. Without a mask, or with an error, the frame is
 * composited with the previous mask.
 */
export type SegmentationCallback = (mask?: SegmentationMask, error?: unknown) => void;

/**
 * Segments video frames for the background processor. Pass one as the `segmenter` option to use
 * a model or runtime other than the default {@link MediaPipeSegmenter}.
 *
 * A backend hands over each mask as a texture in the WebGL2 context of the canvas passed to
 * `init` (`canvas.getContext('webgl2')`), of any size, with the person's opacity in its red
 * channel: 1 for the person, 0 for the background, and values in between for soft edges. The
 * texture's first row is the top of the frame.
 *
 * The processor renders in the same context. A backend that changes state other than bindings and
 * the current program (pixel store parameters, enabled capabilities) restores it. The processor
 * releases the context after `destroy`, so a backend must not lose it itself, as some runtimes do
 * on cleanup.
 *
 * The processor calls `init` when it starts and `destroy` when it stops, and may call `init` again
 * to start over. Frames are segmented one at a time, and `destroy` is called only once a pending
 * segmentation is done.
 */
export interface SegmentationBackend {
  init(options: SegmentationBackendInitOptions): Promise<void>;
  /**
   * Segments `frame` and calls `done` with its mask, either before returning or later. Until then
   * the processor drops the frames that arrive. It closes `frame` afterwards; clone it to keep it
   * longer.
   *
   * Every call has to end in a call to `done` or a synchronous throw, as the video waits for it. A
   * backend that works asynchronously passes its failures to `done`. Only the first call to `done`
   * counts.
   */
  segment(frame: VideoFrame, timestampMs: number, done: SegmentationCallback): void;
  destroy(): void | Promise<void>;
}
