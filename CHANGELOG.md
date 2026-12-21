# @livekit/track-processors

## 0.9.2

### Patch Changes

- Keep the original timestamp when processing a background effect on a video frame at time zero. - [#171](https://github.com/livekit/track-processors-js/pull/171) ([@shi1720](https://github.com/shi1720))

## 0.9.1

### Patch Changes

- Release the frame ticker's worker URL when worker creation fails. - [#166](https://github.com/livekit/track-processors-js/pull/166) ([@Daniel-Kim-Grata](https://github.com/Daniel-Kim-Grata))

## 0.9.0

### Minor Changes

- Blend the background by the segmenter's confidence. The confidence that a pixel is the person is now used as that pixel's opacity, which keeps soft edges such as hair, instead of cutting a feathered binary mask at 0.5. A new `maskBlending` option on `BackgroundProcessor` selects this (`'alpha'`, the default) or the previous behavior (`'binary'`). - [#162](https://github.com/livekit/track-processors-js/pull/162) ([@changt](https://github.com/changt))
  
  `BackgroundTransformer.update()` and `updateTransformerOptions()` now take `UpdatableBackgroundOptions`, the subset of `BackgroundOptions` that applies to a running transformer. Passing `segmenterOptions`, `assetPaths` or `maskBlending` to them is a type error; these are read when the processor is created.
  
  A new `alphaRange: [low, high]` option remaps the confidence before it is used as opacity: at or below `low` a pixel is fully background, at or above `high` fully the person, with a smooth ramp between. It hides partly confident regions that otherwise show through faintly, defaults to `[0, 1]` (the confidence as it is), and can be updated on a running processor.
- Add a `temporalSmoothing` option to `BackgroundProcessor` that blends each mask with the previous one, more where the picture is still, so the edge holds still between frames without trailing behind movement - [#160](https://github.com/livekit/track-processors-js/pull/160) ([@abhinavkrin](https://github.com/abhinavkrin))

### Patch Changes

- Set the composite's blend function on every frame, instead of once at setup, so a segmentation model that changes it (MediaPipe's multiclass segmenter with confidence masks) no longer turns the output white - [#157](https://github.com/livekit/track-processors-js/pull/157) ([@abhinavkrin](https://github.com/abhinavkrin))

## 0.8.3

### Patch Changes

- Log a failing background image passed to the processor's constructor, instead of raising an unhandled promise rejection - [#148](https://github.com/livekit/track-processors-js/pull/148) ([@changt](https://github.com/changt))

- Skip segmentation of a pending first frame when the background processor is destroyed. - [#155](https://github.com/livekit/track-processors-js/pull/155) ([@pcbeingused333](https://github.com/pcbeingused333))

- Report `mode` as `disabled` for a `BackgroundProcessor` created with `mode: 'disabled'`, instead of `background-blur` - [#153](https://github.com/livekit/track-processors-js/pull/153) ([@RaphaelFakhri](https://github.com/RaphaelFakhri))

- Skip segmentation and rendering in `disabled` mode, instead of processing every frame and only hiding the result. `onFrameProcessed` no longer fires while the processor is disabled. - [#151](https://github.com/livekit/track-processors-js/pull/151) ([@changt](https://github.com/changt))

- Export the `FrameProcessingStats` type so `onFrameProcessed` callbacks can be typed - [#143](https://github.com/livekit/track-processors-js/pull/143) ([@changt](https://github.com/changt))

- Keep the current blur or background image on screen until a new background image is ready, and show the camera instead of a black background when the blur radius is set to 0 - [#146](https://github.com/livekit/track-processors-js/pull/146) ([@changt](https://github.com/changt))

- Reject with an `Error` naming the URL when the MediaPipe fileset or a background image fails to load, instead of a bare DOM `Event` - [#149](https://github.com/livekit/track-processors-js/pull/149) ([@changt](https://github.com/changt))

- Release the WebGL context when a video processor is destroyed, instead of leaving it alive until garbage collection - [#144](https://github.com/livekit/track-processors-js/pull/144) ([@changt](https://github.com/changt))

## 0.8.2

### Patch Changes

- Reduce GPU work per frame in the background processor: merge Gaussian blur taps for bilinear fetches, feather the segmentation mask at reduced resolution, enable blending only for the composite pass, disable multisampling, and stop re-uploading a static background image every frame - [#131](https://github.com/livekit/track-processors-js/pull/131) ([@changt](https://github.com/changt))

## 0.8.1

### Patch Changes

- Fix the processed track freezing for remote participants when the sender minimises or occludes the window in browsers without Insertable Streams (Firefox, Safari): the fallback pipeline's render loop is now driven by a worker timer, which keeps ticking while the document is hidden, instead of requestAnimationFrame, which does not. - [#127](https://github.com/livekit/track-processors-js/pull/127) ([@CSantosM](https://github.com/CSantosM))

  Also fix the fallback pipeline running below its configured `maxFps`: the frame gate compared the elapsed time against a fixed interval, which quantised the output rate against any periodic clock (`maxFps: 30` measured 20.8 to 23.0 fps), and is now a drift-free deadline.

  Also validate `maxFps` when the processor is constructed: a value that is not a positive finite number (for example `0`) now throws a `RangeError` instead of leaving the fallback pipeline idle.

## 0.8.0

### Minor Changes

- Add GainAudioProcessor — a reference audio TrackProcessor implementation using the Web Audio API. Includes gain control, browser support detection via `isSupported`, and a complete example in the sample app. Also restructures documentation into separate video and audio processor guides. - [#124](https://github.com/livekit/track-processors-js/pull/124) ([@yepher](https://github.com/yepher))

### Patch Changes

- Fix the background mask coming out clipped and offset when the frame size differs from the track settings (device rotation, iPhone portrait), size the canvas fallback output to the source video's size, and keep the fallback render loop alive when `play()` is rejected. - [#128](https://github.com/livekit/track-processors-js/pull/128) ([@welson-ribbon](https://github.com/welson-ribbon))

## 0.7.2

### Patch Changes

- prevent render loop from breaking when video is paused - [#121](https://github.com/livekit/track-processors-js/pull/121) ([@holzgeist](https://github.com/holzgeist))

## 0.7.1

### Patch Changes

- Update getLogger to return explicit StructuredLogger type - [#118](https://github.com/livekit/track-processors-js/pull/118) ([@1egoman](https://github.com/1egoman))

- Exports BackgroundProcessorWrapper and adds docs - [#117](https://github.com/livekit/track-processors-js/pull/117) ([@1egoman](https://github.com/1egoman))

## 0.7.0

### Minor Changes

- Faster disabling of background transformers - [#102](https://github.com/livekit/track-processors-js/pull/102) ([@holzgeist](https://github.com/holzgeist))

### Patch Changes

- Fix a "black screen flash" which occurs sometimes when restarting the processor wrapper - [#111](https://github.com/livekit/track-processors-js/pull/111) ([@1egoman](https://github.com/1egoman))

- Add logic to BackgroundProcessor to allow dynamically switching modes elegantly - [#107](https://github.com/livekit/track-processors-js/pull/107) ([@1egoman](https://github.com/1egoman))

- Adds logging infrastructure to allow for changing of log levels - [#109](https://github.com/livekit/track-processors-js/pull/109) ([@1egoman](https://github.com/1egoman))

## 0.6.1

### Patch Changes

- cache background image rather than refetch it every time it is enabled - [#100](https://github.com/livekit/track-processors-js/pull/100) ([@1egoman](https://github.com/1egoman))

## 0.6.0

### Minor Changes

- Reduce the intensity of the gray "flash" when enabling the BackgroundProcessor - [#96](https://github.com/livekit/track-processors-js/pull/96) ([@1egoman](https://github.com/1egoman))

## 0.5.8

### Patch Changes

- Only destroy if no newer init method has been invoked - [#90](https://github.com/livekit/track-processors-js/pull/90) ([@lukasIO](https://github.com/lukasIO))

## 0.5.7

### Patch Changes

- fix(deps): include dom-mediacapture-transform types as a dependency - [#86](https://github.com/livekit/track-processors-js/pull/86) ([@CSantosM](https://github.com/CSantosM))

## 0.5.6

### Patch Changes

- Create empty ImageData helper lazily to avoid ssr build time errors - [#80](https://github.com/livekit/track-processors-js/pull/80) ([@lukasIO](https://github.com/lukasIO))

- Add HTMLCanvas fallback if OffscreenCanvas is not available - [#81](https://github.com/livekit/track-processors-js/pull/81) ([@lukasIO](https://github.com/lukasIO))

## 0.5.5

### Patch Changes

- Downsample background before applying blur - [#77](https://github.com/livekit/track-processors-js/pull/77) ([@lukasIO](https://github.com/lukasIO))

- Update mask when ready - [#76](https://github.com/livekit/track-processors-js/pull/76) ([@lukasIO](https://github.com/lukasIO))

## 0.5.4

### Patch Changes

- Smoothen mask edges - [#74](https://github.com/livekit/track-processors-js/pull/74) ([@lukasIO](https://github.com/lukasIO))

## 0.5.3

### Patch Changes

- Dowgrade mediapipe to 0.10.14 - [#72](https://github.com/livekit/track-processors-js/pull/72) ([@lukasIO](https://github.com/lukasIO))

## 0.5.2

### Patch Changes

- Fix device switching on Safari - [#70](https://github.com/livekit/track-processors-js/pull/70) ([@lukasIO](https://github.com/lukasIO))

## 0.5.1

### Patch Changes

- Adds missing object variable "assetPaths" for configurable asset paths in BackgroundProcessor. - [#68](https://github.com/livekit/track-processors-js/pull/68) ([@jonkad](https://github.com/jonkad))

## 0.5.0

### Minor Changes

- Add captureStream fallback for other browsers - [#65](https://github.com/livekit/track-processors-js/pull/65) ([@lukasIO](https://github.com/lukasIO))

- Use webGL for video processors - [#64](https://github.com/livekit/track-processors-js/pull/64) ([@lukasIO](https://github.com/lukasIO))

### Patch Changes

- Expose frame processing stats via optional callback - [#63](https://github.com/livekit/track-processors-js/pull/63) ([@lukasIO](https://github.com/lukasIO))

## 0.4.1

### Patch Changes

- Use putImageData instead of creating new bitmap - [#61](https://github.com/livekit/track-processors-js/pull/61) ([@lukasIO](https://github.com/lukasIO))

## 0.4.0

### Minor Changes

- Update tasks-vision dependency and remove blurred outlines - [#59](https://github.com/livekit/track-processors-js/pull/59) ([@lukasIO](https://github.com/lukasIO))

## 0.3.3

### Patch Changes

- Ignore empty video frames - [#52](https://github.com/livekit/track-processors-js/pull/52) ([@lukasIO](https://github.com/lukasIO))

## 0.3.2

### Patch Changes

- Reload the background image when needed during processor initialization - [#42](https://github.com/livekit/track-processors-js/pull/42) ([@kyleparrott](https://github.com/kyleparrott))

## 0.3.1

### Patch Changes

- Allow configurable asset paths for task vision assets - [#35](https://github.com/livekit/track-processors-js/pull/35) ([@lukasIO](https://github.com/lukasIO))

## 0.3.0

### Minor Changes

- Replace ProcessorPipeline with ProcessorWrapper, allowing for direct transformer updates - [#32](https://github.com/livekit/track-processors-js/pull/32) ([@lukasIO](https://github.com/lukasIO))

## 0.2.8

### Patch Changes

- Update @mediapipe/tasks-vision - [`5be167d`](https://github.com/livekit/track-processors-js/commit/5be167d2f7b0aaf99d691009306691cfe7fa9d77) ([@lukasIO](https://github.com/lukasIO))

## 0.2.7

### Patch Changes

- Expose ProcessorPipeline and VideoTransformer - [#15](https://github.com/livekit/track-processors-js/pull/15) ([@lukasIO](https://github.com/lukasIO))
  Update media vision SDK

## 0.2.6

### Patch Changes

- Publish workflow release - [#12](https://github.com/livekit/track-processors-js/pull/12) ([@lukasIO](https://github.com/lukasIO))
