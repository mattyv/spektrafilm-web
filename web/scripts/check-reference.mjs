// Run with node scripts/check-reference.mjs against a local production preview.
import { devices, webkit } from "@playwright/test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

// Keep the Canon fixture's metadata and sample 4x2 Bayer blocks from its
// uncompressed 10-bit strip so a full control sweep is practical in WebKit.
function smallDng() {
  const source = readFileSync(new URL("../tests/fixtures/canon-a410-chdk.dng", import.meta.url));
  const width = 128, height = 96, offset = 38400, stride = width * 10 / 8;
  const data = Buffer.alloc(offset + height * stride);
  source.copy(data, 0, 0, offset);
  function tag(ifd, key) {
    for (let i = 0; i < data.readUInt16LE(ifd); i++) {
      const pos = ifd + 2 + 12 * i;
      if (data.readUInt16LE(pos) === key) return pos + 8;
    }
    throw Error("Missing DNG tag " + key);
  }
  const raw = data.readUInt32LE(tag(8, 330));
  assert.equal(data.readUInt32LE(tag(raw, 273)), offset);
  for (const [key, value] of [[256, width], [257, height], [278, height], [279, height * stride]]) {
    data.writeUInt32LE(value, tag(raw, key));
  }
  for (const [key, values] of [[50719, [0, 0]], [50720, [width, height]], [50829, [0, 0, height, width]]]) {
    const start = data.readUInt32LE(tag(raw, key));
    values.forEach((value, i) => data.writeUInt32LE(value, start + 4 * i));
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < stride; x += 5) {
      const start = offset + (8 + (y & ~1) * 16 + y % 2) * 2680 + 25 + x * 16;
      source.copy(data, offset + y * stride + x, start, start + 5);
    }
  }
  return data;
}

// The small fixture fits in one uncompressed RGB16 strip.
function compareTiff(file, { width, height, rgba }) {
  assert.equal(file.toString("ascii", 0, 2), "II");
  const ifd = file.readUInt32LE(4);
  const tags = new Map();
  for (let i = 0; i < file.readUInt16LE(ifd); i++) {
    const pos = ifd + 2 + i * 12;
    tags.set(file.readUInt16LE(pos), file.readUInt32LE(pos + 8));
  }
  assert.equal(tags.get(256), width);
  assert.equal(tags.get(257), height);
  assert.equal(tags.get(259), 1);
  assert.equal(tags.get(279), width * height * 6);
  let max = 0, sum = 0, offset = tags.get(273);
  for (let i = 0; i < rgba.length; i++) {
    if (i % 4 === 3) continue;
    const error = Math.abs(rgba[i] - Math.round(file.readUInt16LE(offset) / 257));
    max = Math.max(max, error);
    sum += error;
    offset += 2;
  }
  return { max, mean: sum / (width * height * 3) };
}

async function sweep(browser, raw) {
  const page = await browser.newPage(devices["iPhone 15"]);
  page.setDefaultTimeout(45000);
  page.on("pageerror", console.error);
  await page.goto(process.env.SPEKTRAFILM_E2E_BASE_URL || "http://127.0.0.1:4173");
  await page.waitForSelector("#engine-state.ready", { state: "attached" });
  await page.locator('[data-mode="reference"]').click();
  const photo = raw ? smallDng() : Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 96;
    const ctx = canvas.getContext("2d");
    for (let y = 0; y < 96; y++) for (let x = 0; x < 128; x++) {
      ctx.fillStyle = `rgb(${x * 2},${y * 2},${(x * y) % 256})`;
      ctx.fillRect(x, y, 1, 1);
    }
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }), "base64");
  const source = raw ? "dng" : "jpg";
  await page.locator("#photo-input").setInputFiles({
    name: "sample." + source, mimeType: raw ? "image/x-adobe-dng" : "image/jpeg", buffer: photo,
  });
  const ready = page.getByRole("button", { name: "Show original" });
  await ready.waitFor();
  const sliders = await page.locator('input[type=range]').evaluateAll(inputs =>
    inputs.map(input => ({ name: input.id || input.dataset.setting, value: input.value })));
  assert.ok(sliders.length >= 121);
  let previous;
  for (const slider of sliders) {
    if (process.env.SLIDER_FILTER && !new RegExp(process.env.SLIDER_FILTER).test(slider.name)) continue;
    const jpeg = slider.name === "jpeg-quality";
    if (jpeg) await page.locator("#output-format").selectOption("jpeg");
    const before = await page.locator("#preview-image").getAttribute("src");
    const value = await page.evaluate(({ previous, slider }) => {
      function edit(name, value) {
        const el = document.getElementById(name) || document.querySelector(`input[type=range][data-setting="${name}"]`);
        if (el.disabled) throw Error("Disabled " + name);
        const start = Number(el.value);
        const step = Number(el.step || 1);
        const delta = Math.max(step, Math.abs(start) * .2 || (el.id ? Number(el.max) * .3 : .1));
        el.value = value ?? String(start + (start + delta > Number(el.max) || name.includes("uniformity") ? -delta : delta));
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return el.value;
      }
      if (previous) edit(previous.name, previous.value);
      // Exercise dependent controls with their corresponding effect enabled.
      const group = slider.name.split(".").slice(0, 2).join(".");
      const active = document.querySelector(`input[type=checkbox][data-setting="${group}.active"]`);
      if (active && !active.checked) active.click();
      if (group === "print_render.density_curves_morph") edit("print-contrast", "20");
      if (slider.name.startsWith("enlarger.preflash_") && slider.name.endsWith("filter_shift")) {
        edit("enlarger.preflash_exposure", "0.2");
      }
      if (group === "film_render.halation") edit("halation-highlight-boost", "1");
      if (slider.name === "crop-x") edit("crop-scale", "70");
      if (slider.name === "border") edit("crop-scale", "100");
      if (slider.name === "vignette-midpoint") edit("vignette-amount", "-60");
      if (previous?.name === "vignette-highlights") edit("vignette-amount", "0");
      return edit(slider.name, slider.name === "jpeg-quality" ? "12" : undefined);
    }, { previous, slider });
    assert.notEqual(value, slider.value, slider.name);
    await ready.waitFor();
    const image = page.locator("#preview-image");
    assert.notEqual(await image.getAttribute("src"), before);
    const preview = await image.evaluate(async (img, jpeg) => {
      await img.decode();
      if (jpeg) return [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())];
      const canvas = document.createElement("canvas");
      const width = canvas.width = img.naturalWidth;
      const height = canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return { width, height, rgba: [...ctx.getImageData(0, 0, width, height).data] };
    }, jpeg);
    const download = page.waitForEvent("download");
    await page.locator("#export").evaluate(button => button.click());
    const saved = await download;
    const file = readFileSync(await saved.path());
    await saved.delete();
    const metrics = jpeg ? { identical: file.equals(Buffer.from(preview)) } : compareTiff(file, preview);
    console.log(JSON.stringify({ source, name: slider.name, value, ...metrics }));
    if (jpeg ? !metrics.identical : metrics.max > 1) process.exitCode = 1;
    previous = slider;
  }
  await page.close();
}

const browser = await webkit.launch();
try {
  await Promise.all([true, false].map(raw => sweep(browser, raw)));
} finally {
  await browser.close();
}
