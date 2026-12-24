const title = require('../legacy-form-config/title');
exports.form = {
  forms: {
    draft: { fields: [title, { class: 'SaveButton', definition: { name: 'submit', targetStep: 'review' } }] },
    review: { fields: [title] },
  },
};
