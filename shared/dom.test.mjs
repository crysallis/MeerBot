import test from 'node:test';
import assert from 'node:assert/strict';
import { escHtml, presenceHtml } from './dom.js';

test('escHtml escapes all five characters, including the single quote', () => {
    assert.equal(escHtml(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
    assert.equal(escHtml(null), '');
    assert.equal(escHtml(42), '42');
});

test('presenceHtml leaves out the viewer and is empty when alone', () => {
    assert.equal(presenceHtml({ me: '1', users: [{ discord_id: '1', name: 'Me' }] }), '');
    assert.equal(presenceHtml(null), '');
});

test('presenceHtml shows at most five avatars and a count for the rest', () => {
    const users = Array.from({ length: 7 }, (_, i) => ({ discord_id: String(i), name: `u${i}` }));
    const html = presenceHtml({ me: 'x', users });
    assert.equal((html.match(/class="presence-av"/g) || []).length, 5);
    assert.match(html, /title="2 more">\+2</);
});

test('presenceHtml escapes names and avatar urls', () => {
    const html = presenceHtml({ me: 'x', users: [
        { discord_id: '1', name: '<b>"Eve"</b>', avatar: 'https://cdn/a.png?x="1"' },
        { discord_id: '2', name: '<i>' },
    ] });
    assert.ok(!html.includes('<b>') && !html.includes('<i>'));
    assert.match(html, /src="https:\/\/cdn\/a\.png\?x=&quot;1&quot;"/);
    assert.match(html, /presence-fallback">&lt;</);
});
