const MAX_CHOICES = 25;

const sameNameValue = n => ({ name: String(n), value: n });

function filterChoices(items, focused, toChoice = sameNameValue, label = String) {
    const needle = String(focused ?? '').toLowerCase();
    return items
        .filter(item => label(item).toLowerCase().includes(needle))
        .slice(0, MAX_CHOICES)
        .map(toChoice);
}

function respondFiltered(interaction, items, toChoice = sameNameValue, label = String) {
    return interaction.respond(filterChoices(items, interaction.options.getFocused(), toChoice, label));
}

module.exports = { MAX_CHOICES, filterChoices, respondFiltered };
