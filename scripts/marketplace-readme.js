// Writes README.marketplace.md, the README that goes into the .vsix and onto the VS Code Marketplace.
// GitHub plays the launch video inline from the block between <!-- video:start --> and <!-- video:end -->
// in README.md, but the Marketplace can't play videos, so there the block becomes a poster that opens the
// video on the website.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const eol = readme.includes('\r\n') ? '\r\n' : '\n';

const poster = [
  '<!-- video:start -->',
  '<p align="center">',
  '  <a href="https://djain912.github.io/depcart/#video"><img src="images/launch-poster.jpg" width="820" alt="Play the 30-second DepCart video: search ten registries, spot abandoned packages, see breaking changes, get the right install command, and watch packages for new versions"></a>',
  '  <br>',
  '  <sub><b><a href="https://djain912.github.io/depcart/#video">Watch the 30-second video, with sound</a></b></sub>',
  '</p>',
  '<!-- video:end -->',
].join(eol);

const block = /<!-- video:start -->[\s\S]*?<!-- video:end -->/;
if (!block.test(readme)) {
  throw new Error('README.md needs a <!-- video:start --> ... <!-- video:end --> block');
}
fs.writeFileSync(path.join(root, 'README.marketplace.md'), readme.replace(block, poster));
console.log('Wrote README.marketplace.md');
