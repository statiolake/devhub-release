/** `seconds` of a 220 Hz tone at `amplitude`, as 16-bit PCM bytes: "speech" to the stream's level test. */
export function tone(seconds: number, amplitude = 0.3): Uint8Array {
	const samples = new Int16Array(Math.round(seconds * 16_000));
	for (let i = 0; i < samples.length; i++)
		samples[i] = Math.round(
			Math.sin((i / 16_000) * 2 * Math.PI * 220) * amplitude * 32767,
		);
	return new Uint8Array(samples.buffer);
}
