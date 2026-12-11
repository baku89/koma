;({camera, project}) => {
	const alerts = []

	if (!camera.tethr) {
		alerts.push('Camera must be connected')
		return alerts
	}

	// Lock the exposure so frames don't drift: manual mode, and no *settable*
	// exposure / white-balance control left on "auto" (a control the camera won't
	// let you set — e.g. on a webcam — is left alone).
	if (camera.exposureMode.writable && camera.exposureMode.value !== 'M') {
		alerts.push('Exposure mode must be set to M')
	}

	for (const name of ['aperture', 'shutterSpeed', 'iso', 'whiteBalance']) {
		const config = camera[name]
		if (config.writable && config.value === 'auto') {
			alerts.push(`${name} must not be set to auto`)
		}
	}

	// Exposure that differs from the shot before the capture slot is only
	// pointed out: a string keeps the shutter closed, {level: 'warn' | 'info',
	// message} is shown without stopping the shot.
	const {frame, layer} = project.captureShot
	for (let f = frame - 1; f >= 0; f--) {
		const prev = project.komas[f]?.shots[layer]?.cameraConfigs
		if (!prev) continue
		for (const name of ['aperture', 'shutterSpeed', 'iso', 'exposureComp']) {
			const now = camera[name]?.value
			if (prev[name] == null || now == null) continue
			if (`${prev[name]}` !== `${now}`) {
				alerts.push({
					level: 'warn',
					message: `${name} is ${now}, was ${prev[name]} at ${f}F`,
				})
			}
		}
		break
	}

	return alerts
}
