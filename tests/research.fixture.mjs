import assert from 'node:assert/strict';
import test from 'node:test';

function node(fields = {}, innerText = '') {
  return {
    innerText,
    getAttribute: () => null,
    querySelector: selector => selector.split(', ').map(s => fields[s]).find(Boolean) || null
  };
}

function card(href, text, { top = 50, fields, asin } = {}) {
  return {
    ...node(fields, text),
    getAttribute: name => name === 'data-asin' ? asin : null,
    closest: () => null,
    getBoundingClientRect: () => ({ width: 400, height: 100, left: 0, right: 400, top, bottom: top + 100 }),
    querySelectorAll: () => [{ ...node(), href }]
  };
}

export function registerResearchTests(loadRunHarness) {
  test('research reads prioritize visible results and remove ads, duplicates, redirects and unrelated links', async () => {
    const { app } = await loadRunHarness();
    const read = new Function('window', 'document', 'location', app.researchResultsScript + '\nreturn readResearchResults();');
    const extract = (href, cards, fields) => read(
      { innerWidth: 1024, innerHeight: 768 }, { ...node(fields), querySelectorAll: () => cards }, { href }
    );

    const amazon = 'https://www.amazon.in';
    const asin = 'B012345678';
    const results = extract(amazon + '/s?k=phones', [
      card('/dp/B000000000', 'Offscreen item', { top: -150 }),
      card('/dp/B000000001', 'Sponsored\nAd phone'),
      card('https://other.test/dp/B000000002', 'Wrong host'),
      card('/sspa/click?url=/dp/B000000003', 'Redirect'),
      card('/phone/dp/' + asin + '/ref=test?tag=tracking', 'Phone\n₹54,000\nTomorrow', {
        asin, fields: { h2: node({}, 'Phone'), '.a-icon-alt': node({}, '4.6 out of 5 stars') }
      }),
      card('/dp/' + asin, 'Same item'),
      ...Array.from({ length: 10 }, (_, i) => card('/dp/B11111111' + i, 'Other phone'))
    ]);
    assert.equal(results.length, 8);
    assert.equal(results[0].url, amazon + '/dp/' + asin);
    assert.match(results[0].text, /Phone.*4\.6.*₹54,000.*Tomorrow/);
    assert.equal(new Set(results.map(result => result.url)).size, 8);
    assert.ok(results.every(result => !/Ad phone|Redirect|Offscreen|Wrong host/.test(result.text)));

    const flipkart = 'https://www.flipkart.com';
    const products = extract(flipkart + '/search?q=phones', [
      card('/store', 'Home'),
      card('/phone/p/itmaabb?pid=MOBABC&lid=tracking', 'Phone 256GB\n₹53,000\n4.5\nFree delivery'),
      card('/other-slug/p/itmaabb?pid=MOBABC', 'Duplicate')
    ]);
    assert.equal(products.length, 1);
    assert.equal(products[0].url, flipkart + '/phone/p/itmaabb?pid=MOBABC');
    assert.match(products[0].text, /256GB.*₹53,000.*4\.5.*Free delivery/);

    const videos = extract('https://www.youtube.com/results?search_query=reviews', [
      card('/watch?v=AAAAA000000', 'Promoted\nPhone ad'),
      card('/watch?v=abc_DEF-123&list=playlist', 'Review', {
        fields: { '#video-title': node({}, 'Phone review'), '#channel-name': node({}, 'Test Lab') }
      })
    ]);
    assert.deepEqual(videos, [{ text: 'Phone review | Test Lab', url: 'https://www.youtube.com/watch?v=abc_DEF-123' }]);
    assert.deepEqual(extract('https://amazon.in.example.org/s', [card('/dp/' + asin, 'Wrong host')]), []);
    assert.deepEqual(extract(amazon + '/cart', [card('/dp/' + asin, 'Cart')]), []);
  });

  test('research details report only the current product and its direct URL', async () => {
    const { app } = await loadRunHarness();
    const read = new Function('document', 'location', app.researchResultsScript + '\nreturn readResearchResults();');
    const amazon = read(node({
      '#productTitle': node({}, 'Phone 256GB'),
      '#availability': node({}, 'In stock'),
      '#deliveryBlockMessage': node({}, 'Delivery tomorrow'),
      '#corePrice_feature_div .a-price .a-offscreen': node({}, '₹54,000')
    }), { href: 'https://amazon.in/gp/product/B012345678/ref=example' });
    assert.equal(amazon[0].url, 'https://www.amazon.in/dp/B012345678');
    assert.match(amazon[0].text, /Phone 256GB.*₹54,000.*In stock.*Delivery tomorrow/);

    const flipkart = read(node({
      h1: node({}, 'Phone 256GB'),
      '.Nx9bqj': node({}, '₹53,000'),
      '.XQDdHH': node({}, '4.5')
    }), { href: 'https://www.flipkart.com/phone/p/itmaabb?pid=MOBABC&lid=test' });
    assert.equal(flipkart[0].url, 'https://www.flipkart.com/phone/p/itmaabb?pid=MOBABC');
    assert.match(flipkart[0].text, /Phone 256GB.*₹53,000.*4\.5/);
  });
}
