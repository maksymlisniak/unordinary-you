import type { StoryFormat } from "../../shared/story";

/** Finished stories shown on `/examples`. Their files are in `public/examples/<slug>/`: `pages.json` and `<page>.webp`, or `film.mp4` and `poster.webp`. `story` is the text each was made from. */
export type ExampleStory = { slug: string; format: StoryFormat; mood: string; title: string; story: string };

export const exampleStories: ExampleStory[] = [
  {
    slug: "cow-concert", format: "comicBook", mood: "ligne-claire", title: "The Cow Who Wanted a Concert",
    story: `The village orchestra had one hour until the concert, and the piano was gone.
"Who moves a piano?" cried Madame Brisk, the conductor, waving her baton.
"Not me," said Otto the tuba player. "I can hardly move my tuba."
"Not us," said the twins Pim and Pam, who shared one violin and one long scarf.
Old Mr. Fenn, the pianist, only sighed. "Perhaps it was tired of me."
Lucia, the eleven-year-old who turned his pages, noticed two thin wheel tracks in the gravel. "Follow me!" she said.
The tracks ran past the bakery, over the bridge and up to the farm. There, in the barn, stood the piano, and in front of it stood Bruno the farmer in rubber boots, blushing.
"Did you steal it?" asked Madame Brisk.
"I borrowed it," said Bruno. "My cow Clementine will not give milk without music. But I can't play."
"What does she like?" asked Mr. Fenn.
"Something slow," said Bruno.
Mr. Fenn sat down and played. Clementine closed her eyes. Otto joined in, and then the twins. Outside, people who had been waiting at the empty hall heard the music and came walking up the hill with their chairs.
"It's nearly eight," whispered Lucia. "Should we carry the piano back?"
Madame Brisk looked at the full barn, the lanterns and the happy cow. "Why?" she said. "The concert has already found its hall."
So they played until midnight. In the morning every musician found a bottle of fresh milk at the door, and on Mr. Fenn's bottle was a note: "Same time next week? Clementine is asking."`,
  },
  {
    slug: "red-door", format: "comicBook", mood: "newsprint-pop", title: "Behind the Red Door",
    story: `One night a burglar climbed through the window of a dark living room with an empty sack.
"Good evening," said a voice.
The burglar jumped. He shone his torch around the room and found a green parrot on a perch.
"Ha! It's only a parrot," he laughed. "Where does your owner keep her gold?"
"Behind the red door," said the parrot politely.
"Thank you, silly bird!" The burglar tiptoed to the red door and pulled it open. Behind it sat an enormous bulldog with a shiny gold collar.
"Brutus," called the parrot, "you have a visitor!"
When old Mrs. Plum came home, the burglar was sitting on top of the bookcase, hugging his empty sack, and Brutus was growling below.
"Please, madam," he begged, "call the police!"
The police took the burglar away. Mrs. Plum gave the parrot a biscuit.
"Did he find my gold?" she asked.
"Yes," said the parrot. "Brutus was wearing it."`,
  },
  {
    slug: "red-riding-hood", format: "childrensBook", mood: "garden-watercolor", title: "Little Red Riding Hood",
    story: `Little Red Riding Hood was taking a basket of food to her grandmother when she met a wolf in the woods.

“Where are you going?” he asked.

“To Grandma’s house,” said Red.

The wolf raced ahead, shut Grandma in a cupboard, and climbed into her bed wearing her nightgown.

When Red arrived, she stared at him.

“Grandma, what big ears you have!”

“All the better to hear you with.”

“What big eyes you have!”

“All the better to see you with.”

“And what big teeth you have!”

The wolf grinned. “All the better to—”

“RED!” shouted Grandma from the cupboard. “THAT’S A WOLF!”

Red grabbed a broom and chased him out of the house. Then she let Grandma out, and they shared the food from the basket.

“I knew something was wrong,” Red said. “You’d never wear a nightgown with muddy paws.”

Grandma looked down at her slippers.

“Of course not,” she said, quietly tucking them under the table.`,
  },
  {
    slug: "pie", format: "childrensBook", mood: "felt-theatre", title: "Who Ate My Pie?",
    story: `Bear baked a blueberry pie and set it on the windowsill. When he came back, one slice was missing.
"Who ate my pie?" he growled.
"Not me," squeaked a voice from inside the clock. Bear looked at the clock. The clock ticked innocently.
Bear had an idea. He put on his grandmother's flowered dress and her big hat, sat down by the window and said in a high voice, "Oh dear, who will help an old lady finish this pie?"
The little door of the clock flew open and out tumbled Mole, with a napkin already tied around his neck.
"I will, madam!" he said. Then he saw Bear's furry feet.
Bear took off the hat and laughed until the dress split. They ate the rest of the pie together, down to the last crumb. Then Bear put the empty dish on the windowsill, and Mole climbed back into the clock to tell him when it was time for supper.`,
  },
  {
    slug: "postman", format: "motionStory", mood: "clay-miniatures", title: "The postman",
    story: `Every morning the old postman Emil puts on his blue uniform and cycles past the sea. On his last day of work he delivers a parcel to the lighthouse, but nobody answers. The label says: For Emil. Inside is a captain's white coat and hat. He takes off his uniform, puts on the white coat and hat, and sails away in a small boat while the whole village waves from the pier.`,
  },
  {
    slug: "dandelion", format: "motionStory", mood: "fluid-vector", title: "The dandelion",
    story: `A girl blows on a dandelion and every seed becomes a hot-air balloon. They drift away over the hills until only one tiny balloon is left. It floats back down, grows big enough for her, and carries her up after the others.`,
  },
];
