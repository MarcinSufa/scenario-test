const fixed = process.env.FIXTURE_FIXED === '1';

export const app = {
  page: 'cart',
  total: fixed ? '5' : '10',
  badge: fixed ? '3' : '7',
  emptyMessage: 'Your cart is empty',
};
