// Report which exposure / white-balance controls macOS allows on each camera.
import AVFoundation

let session = AVCaptureDevice.DiscoverySession(
    deviceTypes: [.external, .builtInWideAngleCamera, .continuityCamera],
    mediaType: .video, position: .unspecified)
for d in session.devices {
    print("\(d.localizedName):")
    print("  exposure locked supported:      \(d.isExposureModeSupported(.locked))")
    print("  exposure custom supported:      \(d.isExposureModeSupported(.custom))")
    print("  white balance locked supported: \(d.isWhiteBalanceModeSupported(.locked))")
    print("  focus locked supported:         \(d.isFocusModeSupported(.locked))")
}
