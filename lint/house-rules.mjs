// Oxlint has no `no-restricted-syntax`, so the two syntax bans of this repo are rules of their own.

const noDelete = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow `delete`' },
    messages: {
      noDelete: "Don't use `delete`. Assign undefined and strip it with withoutUndefined(), or destructure the key out.",
    },
  },
  create(context) {
    return {
      UnaryExpression(node) {
        if (node.operator === 'delete') {
          context.report({ node, messageId: 'noDelete' });
        }
      },
    };
  },
};

const noLet = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow `let`' },
    messages: {
      noLet: 'Use `const`. Compute the value with a helper or an expression instead of rebinding.',
    },
  },
  create(context) {
    return {
      VariableDeclaration(node) {
        if (node.kind === 'let') {
          context.report({ node, messageId: 'noLet' });
        }
      },
    };
  },
};

export default {
  meta: { name: 'house-rules' },
  rules: { 'no-delete': noDelete, 'no-let': noLet },
};
