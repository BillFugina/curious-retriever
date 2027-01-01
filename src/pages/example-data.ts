import type { Line, NewPartKey } from '../../server/parts'

/**
 * The sample on /example. Everything here is invented. The document says only what the
 * interview does, as a real one should: example-data.test.tsx holds where each line comes from.
 */

export const EXAMPLE_INTERVIEW: [question: string, answer: string][] = [
  [
    'How do orders reach you today?',
    'Phone calls, texts to my own phone, or people ask at the counter. I write each one on a paper slip and pin it to a board. So does Dani, who works for me.',
  ],
  [
    'What can people order?',
    'Bread and cakes, about a dozen in all. They’re on the shop’s chalkboard with their prices.',
  ],
  [
    'About how many orders do you get in a day?',
    'About 30 on a weekday and 80 on a Saturday. I can bake 40 sourdough loaves a day.',
  ],
  [
    'What do you write on a slip?',
    'A name and phone number, what they want, how many, and the day and time they’ll pick it up. That’s all I need. Customers shouldn’t see each other’s.',
  ],
  ['What goes wrong with the slips?', 'A slip falls behind the counter, or Dani and I both write down the same order.'],
  [
    'What would a good outcome look like?',
    'People order online, and I get one list to bake from each morning. Now I read the board and add it all up.',
  ],
  [
    'When should ordering close for the next day?',
    'At 4 in the afternoon, or sooner if we’ve reached 60 sourdough loaves.',
  ],
  [
    'Earlier you said 40 sourdough loaves a day, and just now 60. Which is it?',
    '60 on Saturdays, 40 on other days. The oven can’t do more.',
  ],
  ['What happens if someone doesn’t collect their order?', 'If they do it twice, they pay in advance from then on.'],
  [
    'Should customers hear back once they’ve ordered?',
    'Yes, a text to say we have it. I haven’t worked out how they’d change or cancel it.',
  ],
  ['Is there anything Dani shouldn’t be able to see?', 'The monthly takings. Those are just for me.'],
  ['Do you want people to pay online?', 'I don’t know yet.'],
  ['Is there anything to leave out for now?', 'Wholesale. I bill two cafes for their bread, and that can wait.'],
  [
    'How would you like to start using it?',
    'Dani and I put in the phone orders for two weeks. Once no order has gone missing for a week, let customers in.',
  ],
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
    line('Rosa', 'Runs the bakery and takes orders. The only one who sees the monthly takings.'),
    line('Dani', 'Works for Rosa and takes orders. Must not see the monthly takings.'),
    line('Customers', 'Order online. Must not see each other’s orders.'),
  ],
  today: [
    line('Taking an order', 'Rosa or Dani writes a slip and pins it to the board.'),
    line('Baking', 'Rosa reads the board and adds up what to bake.'),
  ],
  requirements: [
    line('Must have', 'Customers order online, up to 4 PM the day before.'),
    line('Must have', 'One list each morning of everything to bake.'),
    line('Must have', 'Stop taking orders at the daily limit: 40 sourdough loaves, 60 on Saturdays.'),
    line('Should have', 'Ask for payment in advance after two uncollected orders.'),
  ],
  data: [
    line('Order', 'Name and phone number, what they want, how many, pickup day and time. Today on a paper slip.'),
    line('Bread and cakes', 'About a dozen in all, with prices. Today on the shop’s chalkboard.'),
  ],
  privacy: [
    line('', 'The only personal details kept are a customer’s name and phone number.'),
    line('', 'The monthly takings are for Rosa alone.'),
  ],
  connections: [line('', 'A text to the customer when an order is taken.')],
  rollout: [
    line('First', 'Rosa and Dani enter phone orders for two weeks.'),
    line('Then', 'Open online ordering once no order has gone missing for a week.'),
  ],
  open: [line('', 'Should customers be able to pay online?'), line('', 'How is an order changed or cancelled?')],
}
