import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homepageCss, splitSiteCss } from './split-site-css.mjs';
const tokens = { exact: new Set(['public']), prefixes: [] };
const split = splitSiteCss('@property --x{syntax:"<number>";initial-value:0;inherits:false}@keyframes fade{from{opacity:0}to{opacity:1}}.public,.admin{color:red;&:hover{color:blue}@media(width>400px){color:green}}.admin-only{animation:fade 1s}.public{color:black}', tokens);
assert(split.site.includes('.public')); assert(!split.site.includes('.admin'));
assert(split.deferred.includes('.admin')); assert(!split.deferred.includes('.public'));
assert(split.site.includes('&:hover')); assert(split.deferred.includes('&:hover'), 'Nested interactive states follow their containing selector');
assert(split.site.includes('@property')); assert(!split.deferred.includes('@property'));
assert(split.site.includes('@keyframes')); assert(!split.deferred.includes('@keyframes'));
const actual = splitSiteCss(readFileSync('public/styles/dev.css', 'utf8'));
assert(actual.deferred.includes('.auth-social-button'));
assert(!actual.site.includes('.auth-social-button'), 'Auth-specific styles load on intent');
assert(actual.site.length < readFileSync('public/styles/dev.css', 'utf8').length * 0.9);
const home = homepageCss(actual.site);
for (const name of ['home-picker-tile', 'home-season-panel', 'home-store-tour']) {
  assert(home.includes(`.${name}`), `Complete homepage styles include ${name}`);
}
assert(!home.includes('.auth-social-button'), 'Intent-loaded windows keep their separate stylesheet');
assert(!home.includes('.gdir-cat__link'), 'Unrelated directory surfaces stay out of homepage CSS');
for (const selector of ['.catalog-filter-card', '.catalog-product-card']) {
  assert(actual.site.includes(selector) && !home.includes(selector), selector + ' loads on catalogue navigation');
}
assert(actual.deferred.includes('.admin-overview-alert') && !actual.site.includes('.admin-overview-alert'),
  'Overview styles follow the on-demand admin window');
assert(home.length < actual.site.length * 0.75, 'Homepage sheet must materially reduce site CSS');
console.log('PASS CSS partition, nested hover/media states, shared definitions and storefront size budget');
