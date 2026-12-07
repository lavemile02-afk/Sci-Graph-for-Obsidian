import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { editorInfoField, MarkdownPostProcessorContext, Menu, setIcon, setTooltip } from 'obsidian';
import { bodyOf, locateAnchor } from '../core/anchors';
import { EntryLink } from '../core/entryState';
import type { ReferenceEntry } from '../core/model';
import { norm } from '../core/ids';

/**
 * The button beside each entry of a reference list: it shows the state of the
 * link and opens the target; a menu corrects it. Nothing is written in the note:
 * these are decorations of what the editor and the reading view display.
 */

export interface EntryActions {
	/** The entries of a note, with their links. */
	entries(path: string): { reference: ReferenceEntry; link: EntryLink }[];
	open(link: EntryLink, event: MouseEvent): void;
	retarget(path: string, reference: ReferenceEntry): void;
	reject(path: string, reference: ReferenceEntry): void;
	accept(path: string, reference: ReferenceEntry, target: string): void;
	labelOf(target: string): string;
}

const ICONS: Record<EntryLink['state'], string> = { linked: 'link', ghost: 'ghost', proposed: 'help-circle', unlinked: 'unlink' };
const TIPS: Record<EntryLink['state'], string> = { linked: 'Linked to a note', ghost: 'Linked to a ghost note', proposed: 'Proposed links', unlinked: 'Not linked' };

function makeButton(path: string, reference: ReferenceEntry, link: EntryLink, actions: EntryActions): HTMLElement {
	const button = createSpan({ cls: `sci-graph-margin sci-graph-margin-${link.state}` });
	button.setAttribute('role', 'button');
	button.setAttribute('aria-label', TIPS[link.state]);
	setIcon(button, ICONS[link.state]);
	setTooltip(button, TIPS[link.state]);
	const menu = (event: MouseEvent) => {
		const m = new Menu();
		if (link.target) m.addItem((i) => i.setTitle('Open').setIcon('arrow-up-right').onClick(() => actions.open(link, event)));
		for (const proposal of reference.proposals ?? []) {
			m.addItem((i) => i.setTitle(`Link to ${actions.labelOf(proposal.target)}`).setIcon('link').onClick(() => actions.accept(path, reference, proposal.target)));
		}
		m.addItem((i) => i.setTitle('Choose another work').setIcon('search').onClick(() => actions.retarget(path, reference)));
		if (link.target || reference.proposals?.length) m.addItem((i) => i.setTitle('Reject').setIcon('x').onClick(() => actions.reject(path, reference)));
		m.showAtMouseEvent(event);
	};
	button.addEventListener('mousedown', (event) => event.preventDefault());
	button.addEventListener('click', (event) => {
		event.preventDefault();
		event.stopPropagation();
		if (link.target) actions.open(link, event);
		else menu(event);
	});
	button.addEventListener('contextmenu', (event) => {
		event.preventDefault();
		event.stopPropagation();
		menu(event);
	});
	return button;
}

class ButtonWidget extends WidgetType {
	constructor(
		private readonly path: string,
		private readonly reference: ReferenceEntry,
		private readonly link: EntryLink,
		private readonly actions: EntryActions,
	) {
		super();
	}

	eq(other: ButtonWidget): boolean {
		return other.reference.id === this.reference.id && other.link.state === this.link.state && other.link.target?.id === this.link.target?.id && other.path === this.path && (other.reference.proposals?.length ?? 0) === (this.reference.proposals?.length ?? 0);
	}

	toDOM(): HTMLElement {
		return makeButton(this.path, this.reference, this.link, this.actions);
	}

	ignoreEvent(): boolean {
		return true;
	}
}

function decorations(view: EditorView, actions: EntryActions): DecorationSet {
	const path = view.state.field(editorInfoField, false)?.file?.path;
	const builder = new RangeSetBuilder<Decoration>();
	if (!path) return builder.finish();
	const entries = actions.entries(path);
	if (entries.length === 0) return builder.finish();
	const raw = view.state.doc.toString();
	const body = bodyOf(raw);
	// The editor's document starts with the frontmatter, which the anchors leave out.
	const shift = raw.replace(/\r\n/g, '\n').length - body.length;
	const places = entries.flatMap(({ reference, link }) => {
		const range = locateAnchor(body, reference.anchor);
		return range ? [{ at: range.start + shift, reference, link }] : [];
	});
	places.sort((a, b) => a.at - b.at);
	for (const { at, reference, link } of places) {
		if (at > view.state.doc.length) continue;
		builder.add(at, at, Decoration.widget({ widget: new ButtonWidget(path, reference, link, actions), side: -1 }));
	}
	return builder.finish();
}

/** The editing view. `refresh` asks every open editor to read the links again. */
export function marginExtension(actions: EntryActions, version: () => number) {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			seen = version();
			constructor(view: EditorView) {
				this.decorations = decorations(view, actions);
			}
			update(update: ViewUpdate) {
				if (update.docChanged || this.seen !== version()) {
					this.seen = version();
					this.decorations = decorations(update.view, actions);
				}
			}
		},
		{ decorations: (plugin) => plugin.decorations },
	);
}

/** Entry text as displayed: without Markdown's marks, to compare with what the reading view renders. */
const shown = (text: string): string =>
	norm(text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^<>]*>/g, ' ').replace(/\\(.)/g, '$1'));

/** The reading view: each paragraph or list item that is an entry gets its button. */
export function marginPostProcessor(actions: EntryActions) {
	return (element: HTMLElement, context: MarkdownPostProcessorContext): void => {
		const entries = actions.entries(context.sourcePath);
		if (entries.length === 0) return;
		const byText = new Map(entries.map((e) => [shown(e.reference.anchor.exact), e]));
		for (const block of Array.from(element.querySelectorAll<HTMLElement>('p, li'))) {
			const text = norm(block.textContent ?? '');
			const found = byText.get(text);
			if (!found || block.querySelector('.sci-graph-margin')) continue;
			block.prepend(makeButton(context.sourcePath, found.reference, found.link, actions));
		}
	};
}
