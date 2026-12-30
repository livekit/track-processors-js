import type * as vision from '@mediapipe/tasks-vision';
import { getLogger, LoggerNames } from '../logger';
import { MediaPipeSegmenter, type SegmenterOptions } from '../segmentation/MediaPipeSegmenter';
import type { SegmentationBackend } from '../segmentation/types';
import { errorWithCause } from '../utils';
import VideoTransformer from './VideoTransformer';
import { type AlphaRange, DEFAULT_ALPHA_RANGE, type MaskBlending } from '../webgl/index';
import { TrackTransformerDestroyOptions, VideoTransformerInitOptions } from './types';

export type { SegmenterOptions };

export interface FrameProcessingStats {
  processingTimeMs: number;
  segmentationTimeMs: number;
  filterTimeMs: number;
}

/** The options the `update` method takes: the ones that apply to a running transformer. */
export type UpdatableBackgroundOptions = {
  blurRadius?: number;
  imagePath?: string;
  backgroundDisabled?: boolean;
  alphaRange?: AlphaRange;
  /** called when a new frame is processed */
  onFrameProcessed?: (stats: FrameProcessingStats) => void;
};

/**
 * The options a transformer is constructed with. Those not in {@link UpdatableBackgroundOptions}
 * are read when the transformer starts, so changing them needs a new transformer.
 */
export type BackgroundOptions = UpdatableBackgroundOptions & {
  /**
   * The segmentation model and runtime. Pass a {@link MediaPipeSegmenter} to configure the default
   * one, or your own {@link SegmentationBackend} to use another. Give each processor its own.
   */
  segmenter?: SegmentationBackend;
  /**
   * @deprecated Pass `segmenter: new MediaPipeSegmenter({ baseOptions })`. Ignored when
   * `segmenter` is set.
   */
  segmenterOptions?: SegmenterOptions;
  /**
   * @deprecated Pass `segmenter: new MediaPipeSegmenter({ tasksVisionFileSet, modelAssetPath })`.
   * Ignored when `segmenter` is set.
   */
  assetPaths?: { tasksVisionFileSet?: string; modelAssetPath?: string };
  maskBlending?: MaskBlending;
  temporalSmoothing?: boolean;
};

export default class BackgroundProcessor extends VideoTransformer<BackgroundOptions> {
  static get isSupported() {
    return (
      typeof OffscreenCanvas !== 'undefined' &&
      typeof VideoFrame !== 'undefined' &&
      typeof createImageBitmap !== 'undefined' &&
      !!document.createElement('canvas').getContext('webgl2')
    );
  }

  /** The running segmentation backend, set once it is initialized. */
  segmenter?: SegmentationBackend;

  /**
   * The MediaPipe segmenter, when the backend is a {@link MediaPipeSegmenter}. Setting it has no
   * effect with another backend, and `init` replaces it.
   * @deprecated Use `segmenter`.
   */
  get imageSegmenter(): vision.ImageSegmenter | undefined {
    return this.segmenter instanceof MediaPipeSegmenter ? this.segmenter.imageSegmenter : undefined;
  }

  set imageSegmenter(imageSegmenter: vision.ImageSegmenter | undefined) {
    // A subclass can set this instead of calling init
    this.segmenter ??= new MediaPipeSegmenter();
    if (this.segmenter instanceof MediaPipeSegmenter) {
      this.segmenter.imageSegmenter = imageSegmenter;
    }
  }

  /**
   * The last MediaPipe result, when the backend is a {@link MediaPipeSegmenter}.
   * @deprecated The result is closed by the time it can be read.
   */
  get segmentationResults(): vision.ImageSegmenterResult | undefined {
    return this.segmenter instanceof MediaPipeSegmenter ? this.segmenter.lastResult : undefined;
  }

  backgroundImageAndPath: { imageData: ImageBitmap, path: string } | null = null;

  options: BackgroundOptions;

  segmentationTimeMs: number = 0;

  isFirstFrame = true;

  private maskBlending: MaskBlending = 'alpha';

  /** Set while an asynchronous backend is segmenting a frame. */
  private pendingSegmentation?: Promise<void>;

  private log = getLogger(LoggerNames.ProcessorWrapper);

  constructor(opts: BackgroundOptions) {
    super();
    this.options = opts;
    this.update(opts).catch((err) =>
      this.log.error('Error while applying initial processor options: ', err),
    );
  }

  async init({ outputCanvas, inputElement: inputVideo }: VideoTransformerInitOptions) {
    // Initialize WebGL with appropriate options based on our current state

    await super.init({ outputCanvas, inputElement: inputVideo });

    // Fixed until the next init, as the segmenter may choose its output by it
    this.maskBlending = this.options.maskBlending ?? 'alpha';

    const segmenter =
      this.options.segmenter ??
      new MediaPipeSegmenter({
        tasksVisionFileSet: this.options.assetPaths?.tasksVisionFileSet,
        modelAssetPath: this.options.assetPaths?.modelAssetPath,
        baseOptions: this.options.segmenterOptions,
      });
    await segmenter.init({ canvas: this.canvas!, maskBlending: this.maskBlending });
    this.segmenter = segmenter;

    // Skip loading the image here if update already loaded the image below
    if (this.options?.imagePath) {
      await this.loadAndSetBackground(this.options.imagePath).catch((err) =>
        this.log.error('Error while loading processor background image: ', err),
      );
    }
    if (typeof this.options.blurRadius === 'number') {
      this.gl?.setBlurRadius(this.options.blurRadius);
    }
    this.gl?.setBackgroundDisabled(this.options.backgroundDisabled ?? false);
    this.gl?.setAlphaRange(this.options.alphaRange ?? DEFAULT_ALPHA_RANGE);
    this.gl?.setTemporalSmoothing(this.options.temporalSmoothing ?? false);
  }

  async destroy(options?: TrackTransformerDestroyOptions) {
    // The segmenter renders into the canvas's WebGL context, which super.destroy() releases,
    // so it is closed first. Disabling first passes frames that arrive during the close through.
    this.isDisabled = true;
    const segmenter = this.segmenter;
    this.segmenter = undefined;
    // A failure is logged by the transform() call that is waiting for it
    await this.pendingSegmentation?.catch(() => {});
    await segmenter?.destroy();
    await super.destroy();
    this.backgroundImageAndPath = null;

    if (!options?.willProcessorRestart) {
      this.isFirstFrame = true;
    }
  }

  async loadAndSetBackground(path: string) {
    if (!this.backgroundImageAndPath || this.backgroundImageAndPath?.path !== path) {
      const img = new Image();

      await new Promise((resolve, reject) => {
        img.crossOrigin = 'Anonymous';
        img.onload = () => resolve(img);
        img.onerror = (event) =>
          reject(errorWithCause(`Failed to load background image from ${path}`, event));
        img.src = path;
      });
      const imageData = await createImageBitmap(img);
      this.backgroundImageAndPath = { imageData, path };
    }
    // A later update() switched to another background while the image was loading
    if (this.options.imagePath !== path) {
      return;
    }
    await this.gl?.setBackgroundImage(this.backgroundImageAndPath.imageData);
  }

  async transform(frame: VideoFrame, controller: TransformStreamDefaultController<VideoFrame>) {
    let enqueuedFrame = false;
    try {
      if (!(frame instanceof VideoFrame) || frame.codedWidth === 0 || frame.codedHeight === 0) {
        this.log.debug('empty frame detected, ignoring');
        return;
      }

      let skipProcessingFrame = this.isDisabled || (this.options.backgroundDisabled ?? false);
      if (typeof this.options.blurRadius !== 'number' && typeof this.options.imagePath !== 'string') {
        skipProcessingFrame = true;
      }

      if (skipProcessingFrame) {
        controller.enqueue(frame);
        enqueuedFrame = true;
        return;
      }

      // The canvas.captureStream() fallback doesn't wait for a frame before passing the next one.
      // Frames that arrive while the backend is busy are dropped.
      if (this.pendingSegmentation) {
        return;
      }

      if (!this.canvas) {
        throw TypeError('Canvas needs to be initialized first');
      }
      this.canvas.width = frame.displayWidth;
      this.canvas.height = frame.displayHeight;

      // Render a copy of the first frame is rendered to the screen as soon as possible to act
      // as a less jarring initial state than a solid color while the synchronous work below
      // (segmentation + frame rendering) occurs.
      //
      // Ideally, these sync tasks could be offloaded to a webworker, but this is challenging
      // given WebGLTextures cannot be easily passed in a `postMessage`.
      if (this.isFirstFrame) {
        controller.enqueue(frame.clone());

        // Wait for the frame that was enqueued above to render before doing the sync work
        // below - otherwise, the sync work will take over the event loop and prevent the render
        // from occurring
        if (this.inputVideo) {
          await new Promise((resolve) => {
            this.inputVideo!.requestVideoFrameCallback((_now, e) => {
              const durationUntilFrameRenderedInMs = e.expectedDisplayTime - e.presentationTime;
              setTimeout(resolve, durationUntilFrameRenderedInMs);
            });
          });
        }
      }
      // Checked again, as several frames can have waited for the first one to render
      if (this.isDisabled || !this.segmenter || this.pendingSegmentation) {
        return;
      }
      this.isFirstFrame = false;

      const filterStartTimeMs = performance.now();

      const segmenter = this.segmenter;
      try {
        const segmentation = this.segmentFrame(segmenter, frame);
        // Awaited only if the backend isn't done yet, so that with a synchronous one the frame is
        // composited in the same task.
        if (segmentation) {
          this.pendingSegmentation = segmentation;
          await segmentation;
        }
      } catch (e) {
        // The frame is still composited, with the previous mask, so that the video keeps flowing.
        this.log.error('Error while processing frame: ', e);
      } finally {
        this.pendingSegmentation = undefined;
      }
      // The transformer was destroyed while the backend was working
      if (this.segmenter !== segmenter) {
        return;
      }

      // NOTE: `this.drawFrame` is synchronous, and could take tens of ms to run!
      this.drawFrame(frame);
      if (this.canvas && this.canvas.width > 0 && this.canvas.height > 0) {
        const newFrame = new VideoFrame(this.canvas, {
          timestamp: frame.timestamp,
        });
        controller.enqueue(newFrame);
        const filterTimeMs = performance.now() - filterStartTimeMs;
        const stats: FrameProcessingStats = {
          processingTimeMs: this.segmentationTimeMs + filterTimeMs,
          segmentationTimeMs: this.segmentationTimeMs,
          filterTimeMs,
        };
        this.options.onFrameProcessed?.(stats);
      } else {
        controller.enqueue(frame);
      }
    } catch (e) {
      this.log.error('Error while processing frame: ', e);
    } finally {
      if (!enqueuedFrame) {
        frame.close();
      }
    }
  }

  async update(opts: UpdatableBackgroundOptions) {
    this.options = { ...this.options, ...opts };
    this.gl?.setAlphaRange(this.options.alphaRange ?? DEFAULT_ALPHA_RANGE);

    // The blur or the previous image stays on screen until the new image is ready
    if (opts.imagePath) {
      await this.loadAndSetBackground(opts.imagePath);
      if (this.options.imagePath !== opts.imagePath) {
        return;
      }
    } else {
      this.gl?.setBackgroundImage(null);
    }
    this.gl?.setBlurRadius(opts.blurRadius ?? null);
    this.gl?.setBackgroundDisabled(opts.backgroundDisabled ?? false);
  }

  private async drawFrame(frame: VideoFrame) {
    if (!this.gl) return;
    this.gl?.renderFrame(frame);
  }

  /**
   * Segments a frame and passes its mask on to the compositor. Returns undefined if that is
   * already done, and otherwise a promise for it.
   */
  private segmentFrame(
    segmenter: SegmentationBackend,
    frame: VideoFrame,
  ): Promise<void> | undefined {
    const startTimeMs = performance.now();
    let isCalled = false;
    let isDone = false;
    const segmentation = new Promise<void>((resolve, reject) => {
      segmenter.segment(frame, startTimeMs, (mask, error) => {
        if (isCalled) {
          return;
        }
        isCalled = true;
        if (error !== undefined) {
          reject(error);
          return;
        }
        this.segmentationTimeMs = performance.now() - startTimeMs;
        try {
          // The texture may only be valid during this call, so it can't be left to the promise
          if (mask) {
            this.gl?.updateMask(mask.texture, this.maskBlending, mask.isBackground ?? false, frame);
          }
          isDone = true;
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
    return isDone ? undefined : segmentation;
  }
}
