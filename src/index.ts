import ProcessorWrapper, { ProcessorWrapperOptions } from './ProcessorWrapper';
import BackgroundTransformer, {
  BackgroundOptions,
  FrameProcessingStats,
  SegmenterOptions,
  UpdatableBackgroundOptions,
} from './transformers/BackgroundTransformer';
import type { AlphaRange, MaskBlending } from './webgl/index';

export * from './transformers/types';
export { default as VideoTransformer } from './transformers/VideoTransformer';
export { GainAudioProcessor, type GainAudioProcessorOptions } from './audio/GainAudioProcessor';
export {
  ProcessorWrapper,
  type BackgroundOptions,
  type UpdatableBackgroundOptions,
  type SegmenterOptions,
  type FrameProcessingStats,
  type MaskBlending,
  type AlphaRange,
  BackgroundTransformer,
  type ProcessorWrapperOptions,
};
export * from './logger';
export * from './segmentation';

const DEFAULT_BLUR_RADIUS = 10;

/**
 * Determines if the current browser supports background processors
 */
export const supportsBackgroundProcessors = () =>
  BackgroundTransformer.isSupported && ProcessorWrapper.isSupported;

/**
 * Determines if the current browser supports modern background processors, which yield better performance
 */
export const supportsModernBackgroundProcessors = () =>
  BackgroundTransformer.isSupported && ProcessorWrapper.hasModernApiSupport;

type SwitchBackgroundProcessorBackgroundBlurOptions = {
  mode: 'background-blur';
  /** If unspecified, defaults to {@link DEFAULT_BLUR_RADIUS} */
  blurRadius?: number;
};

type SwitchBackgroundProcessorVirtualBackgroundOptions = {
  mode: 'virtual-background';
  imagePath: string;
};

type SwitchBackgroundProcessorDisabledOptions = {
  mode: 'disabled';
};

export type SwitchBackgroundProcessorOptions =
| SwitchBackgroundProcessorDisabledOptions
| SwitchBackgroundProcessorBackgroundBlurOptions
| SwitchBackgroundProcessorVirtualBackgroundOptions

type BackgroundProcessorCommonOptions = ProcessorWrapperOptions & {
  /**
   * The segmentation model and runtime. Pass a {@link MediaPipeSegmenter} to configure the default
   * one, or your own {@link SegmentationBackend} to use another. Give each processor its own.
   */
  segmenter?: BackgroundOptions['segmenter'];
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
  alphaRange?: AlphaRange;
  onFrameProcessed?: (stats: FrameProcessingStats) => void;
};

type BackgroundProcessorModeOptions = BackgroundProcessorCommonOptions & SwitchBackgroundProcessorOptions;
type BackgroundProcessorLegacyOptions = BackgroundProcessorCommonOptions & {
  mode?: never;
  blurRadius?: number;
  imagePath?: string;
};

export type BackgroundProcessorOptions =
  | BackgroundProcessorModeOptions
  | BackgroundProcessorLegacyOptions;

/**
 * A {@link ProcessorWrapper} that supports applying effects to the background of a video track.
 *
 * For more info and for how to construct this object, see {@link BackgroundProcessor}.
 */
export class BackgroundProcessorWrapper extends ProcessorWrapper<BackgroundOptions, BackgroundTransformer> {
  get mode(): BackgroundProcessorModeOptions['mode'] | 'legacy' {
    const options = this.transformer.options;

    if (options.backgroundDisabled) {
      return 'disabled';
    }

    if (typeof options.imagePath === 'string' && typeof options.blurRadius === 'undefined') {
      return 'virtual-background';
    }

    if (typeof options.imagePath === 'undefined') {
      return 'background-blur';
    }

    return 'legacy';
  }

  async switchTo(options: SwitchBackgroundProcessorOptions) {
    switch (options.mode) {
      case 'background-blur':
        await this.updateTransformerOptions({
          imagePath: undefined,
          blurRadius: options.blurRadius ?? DEFAULT_BLUR_RADIUS,
          backgroundDisabled: false,
        });
        break;
      case 'virtual-background':
        await this.updateTransformerOptions({
          imagePath: options.imagePath,
          blurRadius: undefined,
          backgroundDisabled: false,
        });
        break;
      case 'disabled':
        await this.updateTransformerOptions({ imagePath: undefined, backgroundDisabled: true });
        break;
    }
  }
}

/**
 * Instantiates a background processor that supports blurring the background of a user's local
 * video or replacing the user's background with a virtual background image, and supports switching
 * the active mode later on the fly to avoid visual artifacts.
 *
 * @example
 * const camTrack = currentRoom.localParticipant.getTrackPublication(Track.Source.Camera)!.track as LocalVideoTrack;
 * const processor = BackgroundProcessor({ mode: 'background-blur', blurRadius: 10 });
 * camTrack.setProcessor(processor);
 *
 * // Change to background image:
 * await processor.switchTo({ mode: 'virtual-background', imagePath: 'path/to/image.png' });
 * // Change back to background blur:
 * await processor.switchTo({ mode: 'background-blur', blurRadius: 10 });
 *
 * // Configure the segmentation model, or pass your own SegmentationBackend:
 * const selfHosted = BackgroundProcessor({
 *   mode: 'background-blur',
 *   segmenter: new MediaPipeSegmenter({ modelAssetPath: '/selfie_segmenter.tflite' }),
 * });
 */
export const BackgroundProcessor = (
  options: BackgroundProcessorOptions,
  name = 'background-processor',
) => {
  const isTransformerSupported = BackgroundTransformer.isSupported;
  const isProcessorSupported = ProcessorWrapper.isSupported;

  if (!isTransformerSupported) {
    throw new Error('Background transformer is not supported in this browser');
  }

  if (!isProcessorSupported) {
    throw new Error(
      'Neither MediaStreamTrackProcessor nor canvas.captureStream() fallback is supported in this browser',
    );
  }

  // Extract transformer-specific options and processor options
  let transformer, processorOpts;
  switch (options.mode) {
    case 'background-blur': {
      const {
        // eslint-disable-next-line no-unused-vars
        mode,
        blurRadius = DEFAULT_BLUR_RADIUS,
        segmenter,
        segmenterOptions,
        assetPaths,
        maskBlending,
        temporalSmoothing,
        alphaRange,
        onFrameProcessed,
        ...rest
      } = options;

      processorOpts = rest;
      transformer = new BackgroundTransformer({
        blurRadius,
        segmenter,
        segmenterOptions,
        assetPaths,
        maskBlending,
        temporalSmoothing,
        alphaRange,
        onFrameProcessed,
      });
      break;
    }

    case 'virtual-background': {
      const {
        // eslint-disable-next-line no-unused-vars
        mode,
        imagePath,
        segmenter,
        segmenterOptions,
        assetPaths,
        maskBlending,
        temporalSmoothing,
        alphaRange,
        onFrameProcessed,
        ...rest
      } = options;

      processorOpts = rest;
      transformer = new BackgroundTransformer({
        imagePath,
        segmenter,
        segmenterOptions,
        assetPaths,
        maskBlending,
        temporalSmoothing,
        alphaRange,
        onFrameProcessed,
      });
      break;
    }

    case 'disabled': {
      const {
        segmenter,
        segmenterOptions,
        assetPaths,
        maskBlending,
        temporalSmoothing,
        alphaRange,
        onFrameProcessed,
        ...rest
      } = options;

      processorOpts = rest;
      transformer = new BackgroundTransformer({
        backgroundDisabled: true,
        segmenter,
        segmenterOptions,
        assetPaths,
        maskBlending,
        temporalSmoothing,
        alphaRange,
        onFrameProcessed,
      });
      break;
    }

    default: {
      const {
        blurRadius,
        imagePath,
        segmenter,
        segmenterOptions,
        assetPaths,
        maskBlending,
        temporalSmoothing,
        alphaRange,
        onFrameProcessed,
        ...rest
      } = options;

      processorOpts = rest;
      transformer = new BackgroundTransformer({
        blurRadius,
        imagePath,
        segmenter,
        segmenterOptions,
        assetPaths,
        maskBlending,
        temporalSmoothing,
        alphaRange,
        onFrameProcessed,
      });
      break;
    }
  }

  const processor = new BackgroundProcessorWrapper(transformer, name, processorOpts);

  return processor;
};

/**
 * Instantiates a background processor that is configured in blur mode.
 * @deprecated Use `BackgroundProcessor({ mode: 'background-blur', blurRadius: 10,  ... })` instead.
 */
export const BackgroundBlur = (
  blurRadius: number = DEFAULT_BLUR_RADIUS,
  segmenterOptions?: SegmenterOptions,
  onFrameProcessed?: (stats: FrameProcessingStats) => void,
  processorOptions?: ProcessorWrapperOptions,
) => {
  return BackgroundProcessor(
    {
      blurRadius,
      segmenterOptions,
      onFrameProcessed,
      ...processorOptions,
    },
    'background-blur',
  );
};

/**
 * Instantiates a background processor that is configured in virtual background mode.
 * @deprecated Use `BackgroundProcessor({ mode: 'virtual-background', imagePath: '...', ... })` instead.
 */
export const VirtualBackground = (
  imagePath: string,
  segmenterOptions?: SegmenterOptions,
  onFrameProcessed?: (stats: FrameProcessingStats) => void,
  processorOptions?: ProcessorWrapperOptions,
) => {
  return BackgroundProcessor(
    {
      imagePath,
      segmenterOptions,
      onFrameProcessed,
      ...processorOptions,
    },
    'virtual-background',
  );
};

