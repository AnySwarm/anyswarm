import { Board } from '../../examples/services/persistent-board/business.js';

const board = new Board(process.argv[2]);
const { id, authorId, text } = board.publish('first-agent', 'confirmed finding');
process.send?.({ id, authorId, text });
setInterval(() => {}, 1000);
