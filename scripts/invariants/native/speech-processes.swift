
// Speech capture through the candidate's own reader (gpx2c on: the process list decides).
func speechAnswer() -> Bool? { DriverAssistive.speechCapturing(processes: { DriverAssistive.captureList() }) }
