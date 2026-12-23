const titles = require('../titlePosts');

const EASTER_EGGS_FORUM_ID = '1376292444211118111';

const realDb = () => require('../db');

function isTitleThreadMessage(message) {
    return Boolean(message.channel?.isThread?.() && message.channel.parentId === EASTER_EGGS_FORUM_ID);
}

function postFrom(message) {
    return {
        message_id: message.id,
        thread_id: message.channelId ?? message.channel.id,
        message_url: message.url,
        posted_by: message.author?.id ?? null,
        posted_at: message.createdAt.toISOString(),
    };
}

function handleTitlePost(message, h = realDb()) {
    if (!isTitleThreadMessage(message)) return;

    const title = titles.extractTitle(message.content);
    if (!title) return;

    titles.savePost(h, postFrom(message), title);
    message.react('💾').catch(() => {});
}

function handleTitlePostEdit(message, h = realDb()) {
    if (!isTitleThreadMessage(message)) return;
    titles.savePost(h, postFrom(message), titles.extractTitle(message.content));
}

// A deleted message is often a partial whose thread is not cached, so only skip
// when the channel is known to be somewhere else.
function handleTitlePostDelete(message, h = realDb()) {
    if (message.channel && !isTitleThreadMessage(message)) return;
    titles.removePost(h, message.id);
}

module.exports = {
    EASTER_EGGS_FORUM_ID,
    isTitleThreadMessage,
    postFrom,
    handleTitlePost,
    handleTitlePostEdit,
    handleTitlePostDelete,
};
