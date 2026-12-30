import * as vision from '@mediapipe/tasks-vision';
import { dependencies } from '../../package.json';
import { errorWithCause } from '../utils';
import type { MaskBlending } from '../webgl/index';
import type {
  SegmentationBackend,
  SegmentationBackendInitOptions,
  SegmentationCallback,
} from './types';

export type SegmenterOptions = Partial<vision.ImageSegmenterOptions['baseOptions']>;

export type MediaPipeSegmenterOptions = {
  /** Where to load the tasks-vision WebAssembly files from. Defaults to jsDelivr. */
  tasksVisionFileSet?: string;
  /** The segmentation model. Defaults to MediaPipe's selfie segmenter. */
  modelAssetPath?: string;
  /** Overrides for the segmenter's base options, such as the delegate. */
  baseOptions?: SegmenterOptions;
};

/**
 * The default {@link SegmentationBackend}: a MediaPipe image segmenter sharing the processor's
 * WebGL context, so with the GPU delegate the mask never leaves the GPU.
 */
export class MediaPipeSegmenter implements SegmentationBackend {
  imageSegmenter?: vision.ImageSegmenter;

  /** The last segmentation result. It is closed once `segment` returns. */
  lastResult?: vision.ImageSegmenterResult;

  private options: MediaPipeSegmenterOptions;

  private maskBlending: MaskBlending = 'alpha';

  constructor(options: MediaPipeSegmenterOptions = {}) {
    this.options = options;
  }

  async init({ canvas, maskBlending }: SegmentationBackendInitOptions) {
    const fileSet = await vision.FilesetResolver.forVisionTasks(
      this.options.tasksVisionFileSet ??
        `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${dependencies['@mediapipe/tasks-vision']}/wasm`,
    );

    this.maskBlending = maskBlending;
    this.imageSegmenter = await vision.ImageSegmenter.createFromOptions(fileSet, {
      baseOptions: {
        modelAssetPath:
          this.options.modelAssetPath ??
          'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
        delegate: 'GPU',
        ...this.options.baseOptions,
      },
      canvas,
      runningMode: 'VIDEO',
      outputCategoryMask: maskBlending === 'binary',
      outputConfidenceMasks: maskBlending === 'alpha',
    }).catch((err) => {
      // MediaPipe loads its wasm loader through a <script> tag and rejects with that tag's error
      // Event, which has no message. The script's URL is the only thing identifying the failure.
      if (err instanceof Event) {
        const src = err.target instanceof HTMLScriptElement ? err.target.src : 'unknown URL';
        throw errorWithCause(`Failed to load the MediaPipe tasks-vision fileset from ${src}`, err);
      }
      throw err;
    });
  }

  segment(frame: VideoFrame, timestampMs: number, done: SegmentationCallback) {
    if (!this.imageSegmenter) {
      done();
      return;
    }
    // NOTE: segmentForVideo is synchronous, and blocks the event loop for tens to ~100 ms! It
    // calls back before it returns, with masks that are valid only during the callback.
    this.imageSegmenter.segmentForVideo(frame, timestampMs, (result) => {
      this.lastResult = result;
      const mask =
        this.maskBlending === 'alpha' ? result.confidenceMasks?.[0] : result.categoryMask;
      done(
        mask && {
          texture: mask.getAsWebGLTexture(),
          // Several confidence masks are one per category, the background first.
          isBackground: this.maskBlending === 'binary' || result.confidenceMasks!.length > 1,
        },
      );
      result.close();
    });
  }

  async destroy() {
    const segmenter = this.imageSegmenter;
    this.imageSegmenter = undefined;
    await segmenter?.close();
  }
}
