// A transparent, decodable tile exercises Leaflet's real image pipeline without a CDN.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=', 'base64');

export async function stubMapTiles(page) {
  await page.route('https://*.basemaps.cartocdn.com/**', route => route.fulfill({
    status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' }, body: png,
  }));
}
