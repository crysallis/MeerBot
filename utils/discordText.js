const { EmbedBuilder } = require('discord.js');
const { pickColor } = require('./colors');

const DESCRIPTION_MAX = 4096;
const PAGE_MAX = 3900;
const MESSAGE_TEXT_BUDGET = 5600;

function truncate(text, max) {
    const s = String(text ?? '');
    return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

function plural(n, word, many = `${word}s`) {
    return `${n} ${n === 1 ? word : many}`;
}

function chunkLines(lines, max = PAGE_MAX, sep = '\n') {
    const chunks = [];
    let current = '';
    for (const raw of lines) {
        const line = truncate(raw, max);
        if (!current) current = line;
        else if (current.length + sep.length + line.length <= max) current += sep + line;
        else { chunks.push(current); current = line; }
    }
    if (current) chunks.push(current);
    return chunks;
}

function moreLine(n) {
    return `...and ${n} more`;
}

function takeLines(lines, limit, sep = '\n') {
    const kept = [];
    let used = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = String(lines[i]);
        const cost = (kept.length ? sep.length : 0) + line.length;
        const left = lines.length - i - 1;
        const reserve = left ? sep.length + moreLine(left).length : 0;
        if (used + cost + reserve > limit) {
            return { kept, dropped: lines.length - i };
        }
        kept.push(line);
        used += cost;
    }
    return { kept, dropped: 0 };
}

function fitLines(lines, limit = PAGE_MAX, sep = '\n') {
    const { kept, dropped } = takeLines(lines, limit, sep);
    return dropped ? [...kept, moreLine(dropped)].join(sep) : kept.join(sep);
}

function ts(when, style = 'f') {
    let ms;
    if (when instanceof Date) ms = when.getTime();
    else if (typeof when === 'number') ms = when;
    else {
        const s = String(when);
        ms = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`).getTime();
    }
    return `<t:${Math.floor(ms / 1000)}:${style}>`;
}

function buildPagedEmbeds({ title, lines, header, footer, color, empty = 'Nobody.', budget = MESSAGE_TEXT_BUDGET }) {
    const fixed = (title?.length ?? 0) + (footer?.length ?? 0) + (header ? header.length + 2 : 0);
    const { kept, dropped } = takeLines(lines, Math.max(0, budget - fixed));
    const body = dropped ? [...kept, moreLine(dropped)] : kept;
    const pages = chunkLines(body.length ? body : [empty], PAGE_MAX - (header ? header.length + 2 : 0));
    const c = color ?? pickColor();
    return pages.map((page, i) => {
        const embed = new EmbedBuilder().setColor(c).setDescription(i === 0 && header ? `${header}\n\n${page}` : page);
        if (i === 0 && title) embed.setTitle(title);
        if (i === pages.length - 1 && footer) embed.setFooter({ text: footer });
        return embed;
    });
}

module.exports = { DESCRIPTION_MAX, PAGE_MAX, truncate, plural, chunkLines, fitLines, ts, buildPagedEmbeds };
