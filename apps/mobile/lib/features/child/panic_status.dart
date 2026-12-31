enum PanicUpdate { none, answered, resolved }

/// What the server's panic status means for this device. Until this device's
/// alert is [delivered], the server knows nothing about it.
PanicUpdate panicUpdateFrom(
  Map<String, dynamic> data, {
  required bool delivered,
}) {
  if (!delivered || data['active'] == true) return PanicUpdate.none;
  if (data['waitingParent'] == true) return PanicUpdate.answered;
  if (data['resolved'] == true) return PanicUpdate.resolved;
  return PanicUpdate.none;
}
