# Web colour workflow

SpektraFilm models scene light passing through film, print paper, and a scanner. It expects scene-referred, linear RGB values with correctly declared primaries. The web app owns RAW development, transfer-function decoding, display encoding, ICC tagging, and file I/O.

## Recommended use

1. Open a camera RAW file when possible. JPEG, PNG, and ordinary TIFF files already contain a camera or editor rendering, so the simulation is less physically faithful.
2. Start with **Camera As Shot** white balance. Use the eyedropper or temperature and tint controls if a neutral object is available.
3. Use **PPG quality** for RAW development. The processed preview and export use the selected demosaic method. The engine can switch to Superpixel for large reductions above 24 MP to limit memory use.
4. Keep automatic exposure on initially, then use exposure compensation to choose how the virtual negative is exposed.
5. Pair a negative film with its intended print stock before judging colour. **None — scan film directly** is a different physical output, not a neutral version of a print.
6. Export JPEG or PNG as sRGB for ordinary screens and sharing. Use 16-bit TIFF with ProPhoto RGB, Rec. 2020, or ACES only for a colour-managed workflow.

## Browser pipeline

| Stage | Contract |
| --- | --- |
| Standard image decode | Assume encoded sRGB, decode its transfer curve, then supply linear sRGB to the simulator. |
| RAW decode | Apply black and white levels, demosaic, crop, camera white balance, and the camera matrix; output linear sRGB. |
| Simulation | Linear sRGB → film → optional print → scan. |
| Preview | Edits render automatically. Use **Show original** and **Show edits** to compare the two views. If WebGPU is unavailable, the app automatically uses Reference Quality on the CPU for both previews and exports. |
| Reference export | On phones, process up to 1 MP locally using the bounded preview for standard photos and the original file for RAW. Encode and tag the selected output colour space. |

The browser adapter always declares linear sRGB input because both of its current decoders produce linear sRGB. Imported recipes cannot override that decoder contract.

## Audit against the reference implementation

The following items now match the documented reference contract:

- the simulation receives linear pixels with matching primaries;
- RAW and standard-image input do not receive a second transfer-function decode;
- sensor-linear RAW previews receive an sRGB display encoding before JPEG storage;
- the processed RAW preview and export both start from the original sensor data. Only **Show original** and the queue may show the embedded camera thumbnail;
- output transfer functions and ICC profiles match the selected output colour space;
- RAW auto-orientation and exported orientation metadata are normalized;
- RAW processing does not apply an automatic brightness lift before the simulation.

Known limits:

- the browser assumes sRGB for standard images and does not yet transform arbitrary embedded input ICC profiles;
- the RAW UI currently exposes as-shot and uncorrected white balance, while the Python reference also offers daylight, tungsten, and custom chromatic adaptation;
- Rawler uses a camera colour matrix but does not implement the reference importer’s LibRaw-to-linear-ACES route or the complete DNG profile pipeline, including every ForwardMatrix, HueSatMap, and baseline-exposure behavior;
- on phones, Reference uses the same input and scale for preview and export. JPEG previews use the selected quality. TIFF previews use an 8-bit PNG, so the downloaded TIFF retains finer tonal steps. Fast GPU and desktop previews may render at a lower resolution than the export;
- spectral reconstruction of skin is an active upstream research area, so correctly prepared input can still show stock-dependent skin hue shifts.

## Checking mobile Reference previews

With a production build served on port 4173 and Playwright WebKit installed, run `node scripts/check-reference.mjs` from `web/`. Set `SPEKTRAFILM_E2E_BASE_URL` to use another local preview. The script discovers the sliders, changes each one on a small RAW sample and a JPEG, and compares the displayed pixels with the downloaded RGB16 TIFF at 8-bit precision. For the JPEG quality slider it compares the encoded files directly. The test checks agreement at a representative position for each slider. An effect can be subtle or invisible on a given image.

## Sources

- [SpektraFilm reference documentation](https://github.com/andreavolpato/spektrafilm#readme)
- [Reference RAW processor](https://github.com/andreavolpato/spektrafilm/blob/main/src/spektrafilm/utils/raw_file_processor.py)
- [RawPy processing parameters](https://letmaik.github.io/rawpy/api/rawpy.Params.html)
- [SpektraFilm technical discussion on skin spectra](https://discuss.pixls.us/t/spektrafilm-tech-discussions/57512)
- [Adobe Digital Negative specification](https://helpx.adobe.com/camera-raw/digital-negative.html)
