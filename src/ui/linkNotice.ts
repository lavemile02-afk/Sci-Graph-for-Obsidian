import { Notice } from 'obsidian';

/** A notice that ends with a link ("Undo"): a click on the link closes the notice and runs `run`. */
export function linkNotice(text: string, link: string, run: () => void, duration = 10000): void {
	const message = createFragment();
	message.appendText(`${text} `);
	const anchor = message.createEl('a', { text: link, href: '#' });
	const notice = new Notice(message, duration);
	anchor.addEventListener('click', (event) => {
		event.preventDefault();
		notice.hide();
		run();
	});
}
