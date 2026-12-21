# Tavo board export trial

December 20, 2026, before the board was built.

The handoff asked for one browser trial before the export buttons were designed: turn a locked frame
into a 1080×1080 picture and a 300 dpi letter PDF, fonts included, and write down what happened.

## What was tried

A small static page drew two representative frames: a square social post and an 850×1100 logical-pixel
letter flyer. Both used a project WOFF2 font (`Figtree`), positioned text, rounded shapes, a gradient
and large flat color areas. In headless Chromium, snapdom captured the nodes with `embedFonts: true`:

- the post at exactly 1080×1080, saved as PNG;
- the flyer at exactly 2550×3300 (8.5×11 inches at 300 dpi), encoded as a JPEG and placed as one
  image on a letter-size PDF page.

The PDF was then rasterized back with pdfjs and checked visually.

## What happened

- snapdom produced the requested pixel sizes without scaling the source elements down. The flyer
  source was 850×1100 CSS px and its capture was the full 2550×3300 print raster.
- The embedded WOFF2 font was carried into the capture; the rendered PDF showed the same face,
  weights and spacing as the page.
- Gradients, rounded rectangles and large shapes rendered correctly.
- The picture PDF opened in pdfjs once `GlobalWorkerOptions.workerSrc` was set explicitly; that
  worker path must be part of any verification or preview that uses pdfjs.
- snapdom's output is a picture, not selectable type. At 300 dpi it is suitable for the simple flyers
  and postcards this feature makes, but it is still a raster PDF. Print pieces that need selectable or
  vector type should use the browser's print/Save as PDF path until Tavo's machine can make real PDFs.

## Decision for the board

The browser export is good enough for phase 7: PNG export uses snapdom directly, and print PDF export
is a PDF of full-size pictures at 300 dpi. There is no need to add Satori for the first implementation;
it remains a possible server-side alternative if captures ever need to be made with no browser open.
