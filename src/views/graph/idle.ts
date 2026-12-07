/** The settings of the idle animation. */
export interface IdleSettings {
	enabled: boolean;
	/** Seconds without a click before it starts. */
	delay: number;
}

/** The time without a click: only clicks count as activity (decision 27); moving the mouse, the wheel or the keyboard let it run. */
export class IdleClock {
	constructor(private lastClick: number) {}

	click(now: number): void {
		this.lastClick = now;
	}

	/** Whether the animation should start now. */
	due(now: number, settings: IdleSettings, running: boolean): boolean {
		const delay = Math.max(3, Number(settings.delay) || 300) * 1000;
		return settings.enabled && !running && now - this.lastClick >= delay;
	}
}
