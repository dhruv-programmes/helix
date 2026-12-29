import type { FeedbackKind, FeedbackSource } from "@helix/contracts";
import type { ProjectKey } from "./people.ts";

/** Who wrote (a customer's name, or null for an unknown visitor), what they wrote, and how it came in. */
export type Report = [from: string | null, text: string, source?: FeedbackSource];

/** Feedback on an issue. The first one is what the issue was made from, when a customer reported it. */
export const REPORTS: Record<string, Report[]> = {
  "pay-button": [
    [
      "Callum Reid",
      "Checkout is stuck. If I leave the address alone it works. The moment I pick a different site address, the payment button is dead.",
    ],
    ["Grace Whitlock", "Cannot complete my order. I press Pay now and nothing happens. No error, no spinner, nothing."],
    [
      "Ines Duarte",
      "I changed the delivery address to our new café and now the pay button does nothing. I tried four times. I need these chairs by Friday.",
    ],
    ["Arjun Mehta", "pay now button broken??"],
    [
      "Hannah Birch",
      "I was sending a lamp to my sister, so I typed in her address. After that I could not pay. I reloaded the page and then it worked, but the note I had written for her was gone.",
    ],
    [
      "Oskar Wren",
      "Three of my colleagues could not place orders this morning. All of them ship to a different office than the one on file. Please call me, this is holding up a move.",
      "email",
    ],
    ["Bea Fontaine", "The site lets me get all the way to the end and then ignores me. I will buy it somewhere else."],
    [
      "Marcus Hill",
      "Postcode change, then the button stops responding. Same in Firefox and Chrome. The console says something about reading 'id' of undefined, if that helps.",
    ],
    [
      "Clara Novak",
      "Hello, since yesterday I am unable to pay for my basket. I have moved house and updated the address. Could you take the order by phone?",
      "email",
    ],
    ["Emil Larsen", "Clicking the pay button does not do anything after editing the shipping address."],
    [
      "Sofia Marin",
      "We have an event on Saturday and the checkout will not take our payment for the tableware. I had changed the address to the venue.",
    ],
  ],
  "basket-lost": [
    ["Daniel Osei", "I spent twenty minutes filling my basket, signed in to pay, and it was empty. Everything gone."],
    ["Lucía Ferrer", "Signing in deletes the basket."],
    [
      "Tara Joshi",
      "I had 6 things in my basket. Checkout asked me to sign in. After that: “Your basket is empty”. Really?",
    ],
    ["Karin Ek", "Please keep my items when I sign in. I had to find them all again.", "email"],
  ],
  "search-accents": [
    ["Hugo Lambert", "Searching for étagère gives nothing, but I can see étagères in the shelves category."],
    ["Mateusz Zielinski", "search does not understand accents"],
  ],
  "filter-back": [
    [
      "Eleanor Marsh",
      "Every time I look at a product and go back, my filters are gone and I start again with 400 rugs.",
    ],
    ["Wei Zhang", "Back button loses the selected filters."],
    [
      "Nadia Petrova",
      "I wanted to send my husband a link to the oak tables under £500, but the link opens all tables.",
    ],
    [
      "Samuel Adeyemi",
      "This was better for a few weeks and now it is broken again. The filters reset when I return to the list.",
    ],
    [
      "Ruth Kendall",
      "Please remember what I ticked. Size, colour, price: I have to choose all of it again after each product.",
    ],
  ],
  "vat-total": [
    [
      "Amara Obi",
      "The summary adds VAT to a price that already has VAT. £1,200 became £1,440. Is that what you will charge?",
    ],
    ["Rafael Pinto", "Order total is 20% too high on my trade account."],
    [
      "Dervla Quinn",
      "I stopped before paying because the total did not match the quote your colleague sent me.",
      "email",
    ],
    ["Henrik Moe", "VAT is counted twice in the basket. Please confirm what I will pay."],
  ],
  "slow-category": [
    ["Zoe Carter", "The lighting page takes forever on my phone. I counted to eight."],
    ["Joana Reis", "On the train the category pages never finish loading. The text appears, the pictures do not."],
    ["Yusuf Demir", "Scrolling through the rugs makes my phone hot, and it stutters."],
    ["Molly Fenwick", "why does it take so long to show a list of chairs"],
  ],
  "coupon-case": [
    ["Ruth Kendall", "spring20 says invalid. It is in your email!"],
    ["Zoe Carter", "The code only works if I type it in capital letters. It took me a while to find out."],
    ["Victor Hale", "The discount code from the newsletter does not work."],
  ],
  "address-postcode": [
    ["Aisling Byrne", "I live in Dublin and the form says my postcode is wrong. D02 X285 is correct."],
    ["Dervla Quinn", "Eircodes are not accepted at checkout, so I cannot order for our flats in Cork."],
    ["Nora Vance", "It asks for a valid UK postcode even though I picked Ireland as the country."],
  ],
  "newsletter-popup": [
    ["Lena Hoffmann", "A newsletter box covers the checkout button on my phone and I cannot close it."],
    ["Molly Fenwick", "how do i get rid of the email sign up thing, it is on top of the button"],
    ["Tom Ashdown", "I gave up. The sign-up panel has no X that I can reach on my screen."],
  ],
  "double-order": [
    ["Marcus Hill", "I was charged for two identical orders. I only wanted one.", "email"],
    ["Hannah Birch", "Pressed pay, nothing seemed to happen, pressed again. Now I have two confirmations."],
    ["Yusuf Demir", "Got two order emails within a second. Please cancel one."],
  ],
  "stock-stale": [
    [
      "Eleanor Marsh",
      "I ordered the brass lamp, got a confirmation, and a day later an email that it is sold out. Why can I order something that is not there?",
    ],
    [
      "Bianca Rossi",
      "Two of my last five orders were cancelled because the stock on the website was wrong. I plan projects around these dates.",
      "email",
    ],
    ["Karin Ek", "It said 3 left. There were none."],
    ["Victor Hale", "You sold me a table you do not have."],
  ],
  "cookie-banner": [
    ["Emil Larsen", "I accept or decline the cookies every single time I visit."],
    ["Hugo Lambert", "Your site never remembers my cookie choice."],
  ],
  "date-format": [["Peter Lowe", "Does 04/09 mean the 4th of September or the 9th of April?"]],
  "trade-login-loop": [
    [
      "Callum Reid",
      "I sign in, the page flashes, and I am back at the sign-in page. My colleague, who has only one address, can get in.",
    ],
    [
      "Jonas Falk",
      "Login does not work for our hotel account. The password is correct, I have reset it twice.",
      "email",
    ],
  ],
  "guest-invoice": [
    [
      "Lena Hoffmann",
      "I ordered as a guest and need an invoice for my employer. The link asks me to sign in, but I have no account.",
    ],
    [
      "Omar Farouk",
      "Please send me the VAT invoice for last week's order. The link in your email does not open it.",
      "email",
    ],
  ],
  "safari-date": [
    [
      "Ingrid Solberg",
      "I cannot pick a delivery date. The box is there but there are no days in it. It is an older Mac with Safari.",
    ],
    ["Nora Vance", "The calendar for choosing a delivery day is empty on my iPad."],
    ["Wei Zhang", "Delivery date picker is blank in Safari 15.6"],
  ],
  "quick-view": [["Zoe Carter", "When I try to choose a colour in the small preview window, the window closes."]],
  "price-flicker": [["Lucía Ferrer", "The prices jump from euros to pounds while the page opens. Which one is right?"]],
  "sort-price": [["Nadia Petrova", "I sorted by lowest price, but the reduced lamps are in the middle of the list."]],
  "zoom-mobile": [["Clara Novak", "Pinching the picture zooms everything except the picture."]],
  "basket-note": [
    ["Jonas Falk", "We need our purchase order number on the invoice, otherwise accounting sends it back.", "email"],
    ["Oskar Wren", "Please add a field for a PO number at checkout. I email it to you every single time."],
    ["Amara Obi", "A reference field on orders would help me keep my clients apart."],
  ],
  "wishlist-share": [
    ["Tara Joshi", "I would love to send my wishlist to friends before the wedding."],
    ["Grace Whitlock", "Can I share my list with my partner? I take screenshots now."],
  ],
  "gift-wrap": [["Ruth Kendall", "Do you offer gift wrapping? I would pay for it."]],
  "search-synonyms": [
    ["Victor Hale", "Searched for couch, no results. You sell sofas."],
    ["Molly Fenwick", "typed in cupboard and got nothing, turns out it is called a cabinet here"],
  ],
  "form-errors": [
    [
      "Colin Drury",
      "I use a screen reader. When the card form has a mistake, nothing tells me what is wrong. I only notice that the page did not move on.",
    ],
  ],
  "size-guide": [["Daniel Osei", "How deep is the Marlow sofa? I cannot find it anywhere on the page."]],
  "print-invoice": [["Dervla Quinn", "The printed invoice is missing the VAT column."]],
  "dark-theme": [["Arjun Mehta", "dark mode please"]],
  "bank-loop": [
    [
      "Daniel Osei",
      "My bank's confirmation page keeps reloading. I approved the payment in my banking app three times.",
    ],
    ["Joana Reis", "Stuck in a loop between your shop and my bank."],
    ["Fatima Zahra", "We could not pay today. The bank window opens, closes and opens again without end."],
    [
      "Henrik Moe",
      "The payment is approved in the bank app, but the shop asks for approval again each time. Is my card charged several times?",
      "email",
    ],
    ["Colin Drury", "payment page keeps going round in circles"],
  ],
  "refund-partial": [
    [
      "Eleanor Marsh",
      "I returned one of two chairs and got back more than I paid for it. I do not want trouble later, please check.",
      "email",
    ],
    ["Karin Ek", "The refund looks wrong: £40 instead of £30."],
    ["Ruth Kendall", "You refunded the full price although I had used a discount code.", "email"],
  ],
  "zero-total": [
    ["Samuel Adeyemi", "My gift card covers the full amount, but the order fails with “payment declined”."],
    ["Tom Ashdown", "Can't pay with a gift card if nothing is left to pay."],
  ],
  "expired-card": [
    ["Peter Lowe", "It only said that the payment failed. It turned out my card had expired. You could just tell me."],
  ],
  "receipt-digits": [["Wei Zhang", "The receipt shows a card ending in digits that are not mine.", "email"]],
  "invoice-pdf-cut": [
    ["Rafael Pinto", "My accountant cannot use the invoice PDF, the VAT column is cut off.", "email"],
    ["Bianca Rossi", "Long product names push the tax off the page of the invoice."],
  ],
  "tax-ni": [
    ["Dervla Quinn", "Why am I charged export fees for a delivery to Belfast?", "email"],
    ["Isaac Bright", "The VAT for my order to Derry is different from the same order to Leeds."],
  ],
  "split-payment": [
    ["Mei Tanaka", "Our company card has a limit per payment. Could we split an order over two cards?", "email"],
  ],
  "currency-sek": [["Oskar Wren", "Any plans for Sweden? Our office in Malmö would order tomorrow."]],
  "crash-tracking": [
    ["Arjun Mehta", "Closes when I open tracking. The order arrives in two parcels. Android 14."],
    ["Zoe Carter", "The app closes as soon as I tap on my order."],
    ["Jonas Falk", "The app shuts down when I look up our delivery. Other orders are fine."],
    ["Clara Novak", "Tracking has not opened since the update."],
  ],
  "push-late": [
    [
      "Grace Whitlock",
      "The message that the driver is ten minutes away came at 7 in the evening. He had been here at noon.",
    ],
    ["Lucía Ferrer", "Notifications arrive hours after the parcel."],
    ["Callum Reid", "Drivers wait at empty building sites because the notice reaches us too late.", "email"],
    ["Mateusz Zielinski", "push messages are always late"],
  ],
  "android-signout": [
    ["Yusuf Demir", "I have to sign in again after every update."],
    ["Nora Vance", "Logged out again. Third time this month."],
  ],
  "slot-change": [
    ["Hannah Birch", "I want to move my delivery to Thursday in the app. Why do I have to call?"],
    ["Samuel Adeyemi", "I waited 25 minutes on the phone just to change a time slot."],
    ["Dervla Quinn", "Please add rescheduling to the app."],
    ["Aisling Byrne", "Can I change my delivery time myself somewhere?"],
  ],
  "dark-returns": [
    ["Joana Reis", "The returns page is blank in dark mode. I can see boxes but no text."],
    ["Omar Farouk", "White text on a white background when I try to return something."],
  ],
  "photo-upload": [
    [
      "Ruth Kendall",
      "I tried to send photos of the broken leg of my table five times. It always stops at the second one.",
    ],
    ["Rafael Pinto", "Uploading pictures of damage fails outside. With the wifi at home it works."],
    [
      "Henrik Moe",
      "There is no way to send damage photos from our lodges. The connection is too slow and the app gives up.",
    ],
  ],
  "map-battery": [
    ["Hugo Lambert", "The live map makes my phone very hot."],
    ["Tara Joshi", "Watching the van on the map cost me half my battery."],
  ],
  "wishlist-sync": [["Aisling Byrne", "Things I save on the website do not show up in the app."]],
  portuguese: [["Rafael Pinto", "Some delivery texts are in English although my phone is in Portuguese."]],
  "arrival-hour": [
    ["Rafael Pinto", "Delivery times in the app are one hour off in Lisbon."],
    ["Joana Reis", "The app says 10 to 12, the driver says 11 to 1."],
  ],
  "old-ios": [["Victor Hale", "The app does not open on my old iPhone since the last update."]],
  "tablet-landscape": [["Eleanor Marsh", "The app stays upright when I turn my tablet."]],
  "double-push": [["Callum Reid", "I get every delivery message twice."]],
  "wrong-street": [["Molly Fenwick", "use my location puts me in the next street"]],
};

export interface LooseReport {
  from: string | null;
  text: string;
  project: ProjectKey;
  kind: FeedbackKind;
  source?: FeedbackSource;
  /** Days before now. */
  age: number;
  dismissed?: true;
}

/** Not on any issue: what waits in the inbox, and what the team set aside. Some describe a known problem anew. */
export const LOOSE: LooseReport[] = [
  {
    from: "Andre Silva",
    text: "The button at the end of the checkout is dead on my phone. I had just corrected my postcode.",
    project: "SHOP",
    kind: "bug",
    age: 0.07,
  },
  {
    from: "Tara Joshi",
    text: "My card was approved, but the page keeps sending me back to the bank.",
    project: "SHOP",
    kind: "bug",
    age: 0.19,
  },
  {
    from: "Mei Tanaka",
    text: "Could you show the lead time for made-to-order furniture before the checkout? My clients ask me every time.",
    project: "SHOP",
    kind: "feature",
    age: 0.42,
  },
  {
    from: "Lena Hoffmann",
    text: "“In stock only” still shows items with a wait of four weeks.",
    project: "SHOP",
    kind: "bug",
    age: 0.8,
  },
  {
    from: "Jonas Falk",
    text: "We would like one invoice per month instead of one per order.",
    project: "PAY",
    kind: "feature",
    source: "email",
    age: 1.1,
  },
  {
    from: "Isaac Bright",
    text: "The new lamp pages are great. The photos in real rooms helped me decide.",
    project: "SHOP",
    kind: "general",
    age: 1.3,
  },
  {
    from: "Hugo Lambert",
    text: "The delivery alert came twice, on my phone and on my old one.",
    project: "APP",
    kind: "bug",
    age: 1.6,
  },
  {
    from: "Grace Whitlock",
    text: "Can I get a reminder when something from my wishlist goes on sale?",
    project: "APP",
    kind: "feature",
    age: 1.9,
  },
  {
    from: "Nadia Petrova",
    text: "The assembly guide for the Tove shelf opens a blank page.",
    project: "SHOP",
    kind: "bug",
    age: 2.4,
  },
  {
    from: "Colin Drury",
    text: "The text on the order page is tiny, and zooming in cuts off the price.",
    project: "SHOP",
    kind: "bug",
    age: 2.7,
  },
  {
    from: "Karin Ek",
    text: "Thank you for the quick refund. That was easy.",
    project: "PAY",
    kind: "general",
    source: "email",
    age: 3.2,
  },
  {
    from: "Bianca Rossi",
    text: "Is there a way to download product sheets in bulk? We prepare offers with them.",
    project: "SHOP",
    kind: "feature",
    age: 4.1,
  },
  {
    from: "Tom Ashdown",
    text: "The app asks for my location every time I open it.",
    project: "APP",
    kind: "bug",
    age: 4.4,
  },
  {
    from: "Emil Larsen",
    text: "The same chair had different prices in the app and on the website this morning.",
    project: "APP",
    kind: "bug",
    age: 5.3,
  },
  {
    from: "Fatima Zahra",
    text: "Could several people share one trade account, each with their own sign-in?",
    project: "SHOP",
    kind: "feature",
    source: "email",
    age: 6.2,
  },
  {
    from: null,
    text: "Is the shop in Leeds open on Sundays?",
    project: "SHOP",
    kind: "general",
    age: 9.4,
    dismissed: true,
  },
  {
    from: "Andre Silva",
    text: "Where is my order? It was due yesterday.",
    project: "SHOP",
    kind: "general",
    age: 16.5,
    dismissed: true,
  },
  {
    from: null,
    text: "We bring 10,000 visitors to your website. Reply for prices.",
    project: "SHOP",
    kind: "general",
    age: 22.1,
    dismissed: true,
  },
  {
    from: "Peter Lowe",
    text: "Sorry, wrong button.",
    project: "SHOP",
    kind: "general",
    age: 30.8,
    dismissed: true,
  },
  { from: null, text: "Do you buy used furniture?", project: "SHOP", kind: "general", age: 44.3, dismissed: true },
  {
    from: "Molly Fenwick",
    text: "do you ship to canada",
    project: "SHOP",
    kind: "general",
    age: 61.7,
    dismissed: true,
  },
];
