---
'@livekit/track-processors': minor
---

Make the segmentation model pluggable: `BackgroundProcessor` takes a `segmenter` option, which is either a `MediaPipeSegmenter`, the default, or your own `SegmentationBackend`. `segmenterOptions` and `assetPaths` are deprecated in favor of `segmenter: new MediaPipeSegmenter({ ... })`. They still work, but are ignored when `segmenter` is set. `BackgroundTransformer.imageSegmenter` and `segmentationResults` are deprecated too, and `segmentationResults` is now read-only.
