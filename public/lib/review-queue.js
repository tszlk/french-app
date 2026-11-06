// The reviews step's cards in order. `record` puts a card that ended wrong (rated Again)
// once more at the end of `queue`, so it is retried before the step ends; once per card.
export function reviewQueue(cards) {
  const queue = [...cards];
  const retried = new Set();
  function record(card, { verdict, rating }) {
    if ((rating === 'again' || verdict === 'wrong') && !retried.has(card.cardId)) {
      retried.add(card.cardId);
      queue.push(card);
    }
  }
  return { queue, record };
}
