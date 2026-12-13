// Analytical normalization only. No alteration of app screenshots or generated artwork.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
const require = createRequire(resolve('packages/client/package.json'));
const Jimp = createRequire(require.resolve('miniprogram-automator'))('jimp');
const folder = resolve('docs/design/qa/v2');
const pairs = [
  ['home','01-home-states.png',[23,110,398,783],'home-reference-state.png'],
  ['detail','04-trip-states.png',[24,107,462,925],'trip-reference-state.png'],
  ['share','07-share-states.png',[27,126,459,899],'share-reference-state.png'],
  ['expired','07-share-states.png',[508,126,459,899],'share-expired.png'],
];
const records=[];
for(const [name,reference,crop,capture] of pairs) {
  const raw=await Jimp.read(resolve('docs/design/approved-v2',reference)), actual=await Jimp.read(resolve(folder,capture));
  const normalized=raw.clone().crop(...crop).resize(390,753);
  const implementation=actual.clone().resize(390,753);
  const pair = new Jimp(796,753,0xffffffff).composite(normalized,0,0).composite(implementation,406,0);
  await pair.writeAsync(resolve(folder,`compare-${name}.png`));
  await pair.clone().crop(0,0,796,350).writeAsync(resolve(folder,`compare-${name}-focus.png`));
  records.push({name,reference,sourcePixels:[raw.bitmap.width,raw.bitmap.height],crop,capture,capturePixels:[actual.bitmap.width,actual.bitmap.height],normalizedAppContent:[390,753],order:'approved reference left; current implementation right',note:'Native navigation excluded; source boards have approximate content heights and no full physical status bar.'});
}
await writeFile(resolve(folder,'comparison-normalization.json'),JSON.stringify(records,null,2));
console.log(JSON.stringify(records));
