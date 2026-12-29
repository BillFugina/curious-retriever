import type { Line, NewPartKey } from '../../server/parts'

/** The sample on /example. Everything here is invented. */

export const EXAMPLE_INTERVIEW: [question: string, answer: string][] = [
  [
    'How do orders reach you today?',
    'Phone calls, texts to my own phone, or people ask at the counter. I write each one on a paper slip and pin it to a board.',
  ],
  ['About how many orders is that?', 'About 30 on a weekday and 80 on a Saturday.'],
  ['What goes wrong with the slips?', 'A slip falls behind the counter, or Dani and I both write down the same order.'],
  ['What would a good outcome look like?', 'People order online, and I get one list to bake from each morning.'],
  ['When should ordering close for the next day?', 'At 4 in the afternoon.'],
  [
    'Earlier you said 40 sourdough loaves a day, and just now 60. Which is it?',
    '60 on Saturdays, 40 on other days. The oven can’t do more.',
  ],
  ['What happens if someone doesn’t collect their order?', 'If they do it twice, they pay in advance from then on.'],
  ['Is there anything Dani shouldn’t be able to see?', 'The monthly takings.'],
  ['Do you want people to pay online?', 'I don’t know yet.'],
]

const line = (label: string, text: string): Line => ({ label, text })

export const EXAMPLE_PARTS: Record<NewPartKey, Line[]> = {
  problem: [
    line('', 'Orders for bread and cakes arrive by phone, text and at the counter, and are kept on paper slips.'),
    line('', 'About 30 orders on a weekday and 80 on a Saturday. Slips get lost and orders get written twice.'),
  ],
  goals: [
    line('Goal', 'Customers order online, and there is one list to bake from each morning.'),
    line('Left out for now', 'Wholesale billing for the two cafes.'),
  ],
  users: [
    line('Rosa', 'Sees everything.'),
    line('Dani', 'Takes phone orders and hands out bread. Must not see the monthly takings.'),
    line('Customers', 'Order and see only their own orders.'),
  ],
  today: [
    line('Taking an order', 'Rosa or Dani writes a slip and pins it to the board.'),
    line('Baking', 'Rosa reads the board and adds up what to bake.'),
  ],
  requirements: [
    line('Must have', 'Customers order online, up to 4 PM the day before.'),
    line('Must have', 'One list each morning of everything to bake.'),
    line('Must have', 'Stop taking orders at the daily limit: 40 loaves, 60 on Saturdays.'),
    line('Should have', 'Ask for payment in advance after two uncollected orders.'),
  ],
  data: [
    line('Order', 'Who, what, how many, pickup day and time, paid or not. Today on a paper slip.'),
    line('Bread and cakes', 'About a dozen items with prices. Today on the shop’s chalkboard.'),
  ],
  privacy: [
    line('', 'Customers give a name and a phone number only.'),
    line('', 'The monthly takings are for Rosa alone.'),
  ],
  connections: [line('', 'A text to the customer when an order is taken.')],
  rollout: [
    line('First', 'Rosa and Dani enter phone orders for two weeks.'),
    line('Then', 'Open online ordering once no order has gone missing for a week.'),
  ],
  open: [line('', 'Should customers be able to pay online?'), line('', 'How is an order changed or cancelled?')],
}
