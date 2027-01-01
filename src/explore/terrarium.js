/** Decode one Terrarium RGB sample to meters. height = R*256 + G + B/256 - 32768 */
export function decodeTerrariumHeight(r, g, b) {
  return r * 256 + g + b / 256 - 32768;
}

export function decodeTerrariumImageData(data, width, height) {
  const out = new Float32Array(width * height);
  for (let i = 0, p = 0; i < out.length; i += 1, p += 4) {
    out[i] = decodeTerrariumHeight(data[p], data[p + 1], data[p + 2]);
  }
  return out;
}

export function lonToTileX(lon, zoom) {
  return ((lon + 180) / 360) * 2 ** zoom;
}

export function latToTileY(lat, zoom) {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** zoom;
}

export function tileXToLon(x, zoom) {
  return (x / 2 ** zoom) * 360 - 180;
}

export function tileYToLat(y, zoom) {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** zoom;
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
}
