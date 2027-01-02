import 'dart:async';

import 'package:firebase_analytics/firebase_analytics.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart' show Locale;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/config.dart';
import '../../core/network/api_client.dart';
import '../../core/notifications/push_service.dart';
import '../../core/storage/session_store.dart';
import '../../l10n/app_localizations.dart';
import '../child/location_tracking_channel.dart';

enum AppRole { parent, child, guardian }

class AuthState {
  const AuthState({
    this.token,
    this.userId,
    this.role,
    this.name,
    this.loading = false,
    this.restoring = false,
    this.awaitingOtp = false,
    this.error,
  });

  final String? token;
  final String? userId;
  final AppRole? role;
  final String? name;
  final bool loading;
  /// True only while reading/refreshing persisted session at app start.
  final bool restoring;
  final bool awaitingOtp;
  final String? error;

  bool get isAuthenticated => token != null && userId != null && role != null;

  AuthState copyWith({
    String? token,
    String? userId,
    AppRole? role,
    String? name,
    bool? loading,
    bool? restoring,
    bool? awaitingOtp,
    String? error,
    bool clearError = false,
  }) {
    return AuthState(
      token: token ?? this.token,
      userId: userId ?? this.userId,
      role: role ?? this.role,
      name: name ?? this.name,
      loading: loading ?? this.loading,
      restoring: restoring ?? this.restoring,
      awaitingOtp: awaitingOtp ?? this.awaitingOtp,
      error: clearError ? null : (error ?? this.error),
    );
  }
}

final apiClientProvider = Provider<ApiClient>((ref) => ApiClient());

final authControllerProvider =
    StateNotifierProvider<AuthController, AuthState>((ref) {
  return AuthController(
    api: ref.watch(apiClientProvider),
    store: ref.watch(sessionStoreProvider),
  );
});

class AuthController extends StateNotifier<AuthState> {
  AuthController({required this.api, required this.store})
      : super(const AuthState(restoring: true)) {
    api.refreshToken = ensureFreshToken;
    restore();
  }

  final ApiClient api;
  final SessionStore store;

  String? _verificationId;
  int? _resendToken;
  String? _pendingName;
  String? _pendingPhone;
  AppRole? _pendingRole;

  /// Token for the live socket, or null when signed out. Throws when a token
  /// cannot be fetched right now, e.g. while offline.
  Future<String?> liveToken({required bool forceRefresh}) async {
    if (!state.isAuthenticated) return null;
    final userId = state.userId;
    final token = await ensureFreshToken(forceRefresh: forceRefresh);
    if (!state.isAuthenticated || state.userId != userId) return null;
    if (token == null) throw StateError('token_unavailable');
    return token;
  }

  /// Refresh the Firebase ID token (or return current dev token). Without
  /// [forceRefresh], Firebase returns its cached token while it is valid.
  Future<String?> ensureFreshToken({bool forceRefresh = true}) async {
    if (AppConfig.useDevAuth) {
      final token = state.token ?? await store.token();
      if (token != null) api.setToken(token);
      return token;
    }
    if (Firebase.apps.isEmpty) return state.token;
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) return null;
    final before = state;
    try {
      final token = await user.getIdToken(forceRefresh);
      if (token == null || token.isEmpty) return null;
      // Signed out meanwhile: do not bring the old session back.
      if (before.isAuthenticated && state.userId != before.userId) return null;
      api.setToken(token);
      final userId = state.userId ?? await store.userId();
      final role = state.role?.name ?? await store.role();
      final name = state.name ?? await store.name() ?? '';
      if (userId != null && role != null) {
        await store.save(
          token: token,
          userId: userId,
          role: role,
          name: name,
        );
      }
      if (state.isAuthenticated && state.token != token) {
        state = state.copyWith(token: token);
      }
      return token;
    } catch (_) {
      return null;
    }
  }

  Future<void> restore() async {
    state = state.copyWith(restoring: true, clearError: true);
    try {
      var token = await store.token();
      final userId = await store.userId();
      final roleRaw = await store.role();
      final name = await store.name();
      if (token == null || userId == null || roleRaw == null) {
        state = const AuthState();
        return;
      }

      if (!AppConfig.useDevAuth && Firebase.apps.isNotEmpty) {
        final user = FirebaseAuth.instance.currentUser;
        if (user == null) {
          await store.clear();
          await _stopTracking();
          state = const AuthState();
          return;
        }
        token = await user.getIdToken(true);
        if (token == null) {
          await store.clear();
          await _stopTracking();
          state = const AuthState();
          return;
        }
        await store.save(
          token: token,
          userId: userId,
          role: roleRaw,
          name: name ?? '',
        );
      }

      api.setToken(token);
      state = AuthState(
        token: token,
        userId: userId,
        role: AppRole.values.byName(roleRaw),
        name: name,
      );
    } catch (_) {
      // Secure storage unavailable (e.g. widget tests) — start logged out.
      state = const AuthState();
    }
  }

  /// Wake Render free-tier before session calls (OTP / invite).
  void _warmApiInBackground() {
    unawaited(() async {
      try {
        await api.get('/health', timeout: const Duration(seconds: 60));
      } catch (_) {}
    }());
  }

  Future<void> login({
    required String name,
    required String phone,
    required AppRole role,
  }) async {
    state = state.copyWith(loading: true, awaitingOtp: false, clearError: true);
    try {
      if (AppConfig.useDevAuth) {
        await _completeDevLogin(name: name, phone: phone, role: role);
        return;
      }
      _warmApiInBackground();
      await _startPhoneOtp(
        name: name.trim(),
        phone: normalizePhoneE164(phone),
        role: role,
      );
    } catch (e) {
      state = state.copyWith(
        loading: false,
        awaitingOtp: false,
        error: _friendlyAuthError(e),
      );
    }
  }

  Future<void> confirmOtp(String smsCode) async {
    final verificationId = _verificationId;
    final name = _pendingName;
    final phone = _pendingPhone;
    final role = _pendingRole;
    if (verificationId == null ||
        name == null ||
        phone == null ||
        role == null) {
      state = state.copyWith(error: 'Sesi OTP tidak valid. Minta kode ulang.');
      return;
    }

    state = state.copyWith(loading: true, clearError: true);
    try {
      final credential = PhoneAuthProvider.credential(
        verificationId: verificationId,
        smsCode: smsCode.trim(),
      );
      await _signInAndCreateSession(
        credential: credential,
        name: name,
        phone: phone,
        role: role,
      );
    } catch (e) {
      state = state.copyWith(loading: false, error: _friendlyAuthError(e));
    }
  }

  Future<void> resendOtp() async {
    final name = _pendingName;
    final phone = _pendingPhone;
    final role = _pendingRole;
    if (name == null || phone == null || role == null) {
      state = state.copyWith(error: 'Sesi OTP tidak valid. Isi formulir lagi.');
      return;
    }
    state = state.copyWith(loading: true, clearError: true);
    try {
      await _startPhoneOtp(name: name, phone: phone, role: role, resend: true);
    } catch (e) {
      state = state.copyWith(loading: false, error: _friendlyAuthError(e));
    }
  }

  void cancelOtp() {
    _verificationId = null;
    _resendToken = null;
    _pendingName = null;
    _pendingPhone = null;
    _pendingRole = null;
    state = state.copyWith(awaitingOtp: false, loading: false, clearError: true);
  }

  /// Child joins via parent invite code (no phone match needed).
  Future<void> joinWithInvite({
    required String name,
    required String inviteCode,
  }) async {
    state = state.copyWith(loading: true, awaitingOtp: false, clearError: true);
    try {
      _warmApiInBackground();
      final joined = await api.post('/api/v1/child-invites/join', body: {
        'name': name.trim(),
        'code': inviteCode.trim().toUpperCase(),
      });

      final firebaseUid = joined['firebaseUid'] as String;
      final userId = joined['userId'] as String;
      final displayName = (joined['name'] as String?)?.trim().isNotEmpty == true
          ? joined['name'] as String
          : name.trim();

      late final String token;
      if (AppConfig.useDevAuth) {
        token = joined['tokenHint'] as String? ?? 'dev:$firebaseUid';
      } else {
        final customToken = joined['customToken'] as String?;
        if (customToken == null || customToken.isEmpty) {
          throw StateError(
            _authL10n().serverMissingCustomToken,
          );
        }
        final cred =
            await FirebaseAuth.instance.signInWithCustomToken(customToken);
        final idToken = await cred.user?.getIdToken();
        if (idToken == null) {
          throw StateError(_authL10n().sessionTokenFailed);
        }
        token = idToken;
      }

      api.setToken(token);
      await store.save(
        token: token,
        userId: userId,
        role: AppRole.child.name,
        name: displayName,
      );

      state = AuthState(
        token: token,
        userId: userId,
        role: AppRole.child,
        name: displayName,
      );
    } catch (e) {
      state = state.copyWith(loading: false, error: _friendlyAuthError(e));
    }
  }

  /// Tracking restarts by itself after a reboot, so its saved session has to
  /// go whenever this one ends.
  Future<void> _stopTracking() async {
    final channel = LocationTrackingChannel();
    try {
      await channel.stop();
      await channel.clearZoneGeofences();
    } catch (_) {
      // Not available on this platform.
    }
  }

  Future<void> logout() async {
    // Clear local session first so UI returns to login immediately.
    // Awaiting Firebase signOut before this made "Keluar" look broken when
    // signOut was slow, and a later completion looked like the back arrow
    // had logged the user out.
    _verificationId = null;
    _resendToken = null;
    _pendingName = null;
    _pendingPhone = null;
    _pendingRole = null;
    api.setToken(null);
    state = const AuthState();
    try {
      await store.clear();
    } catch (_) {}
    await _stopTracking();
    if (!AppConfig.useDevAuth && Firebase.apps.isNotEmpty) {
      try {
        await FirebaseAuth.instance.signOut();
      } catch (_) {}
      try {
        await PushService.unregister();
      } catch (_) {}
    }
  }

  Future<void> _completeDevLogin({
    required String name,
    required String phone,
    required AppRole role,
  }) async {
    final firebaseUid = _devUid(role, phone);
    final token = 'dev:$firebaseUid';
    api.setToken(token);

    final session = await api.post('/api/v1/auth/session', body: {
      'name': name.trim(),
      'phone': phone.trim(),
      'role': role.name,
    });

    final userId = session['userId'] as String;
    await store.save(
      token: token,
      userId: userId,
      role: role.name,
      name: name.trim(),
    );

    state = AuthState(
      token: token,
      userId: userId,
      role: role,
      name: name.trim(),
    );
    _logLoginCompletedIfAllowed(role);
  }

  Future<void> _startPhoneOtp({
    required String name,
    required String phone,
    required AppRole role,
    bool resend = false,
  }) async {
    _pendingName = name;
    _pendingPhone = phone;
    _pendingRole = role;

    // Debug builds: skip Play Integrity / reCAPTCHA so test numbers reach
    // codeSent on physical devices (Samsung etc.) without hanging on "...".
    if (kDebugMode) {
      await FirebaseAuth.instance.setSettings(
        appVerificationDisabledForTesting: true,
      );
    }

    final completer = Completer<void>();

    await FirebaseAuth.instance.verifyPhoneNumber(
      phoneNumber: phone,
      forceResendingToken: resend ? _resendToken : null,
      verificationCompleted: (PhoneAuthCredential credential) async {
        try {
          await _signInAndCreateSession(
            credential: credential,
            name: name,
            phone: phone,
            role: role,
          );
          if (!completer.isCompleted) completer.complete();
        } catch (e) {
          if (!completer.isCompleted) completer.completeError(e);
        }
      },
      verificationFailed: (FirebaseAuthException e) {
        if (!completer.isCompleted) completer.completeError(e);
      },
      codeSent: (String verificationId, int? resendToken) {
        // Instant verification may already have signed in; do not reopen OTP UI.
        if (state.isAuthenticated) return;
        _verificationId = verificationId;
        _resendToken = resendToken;
        state = state.copyWith(
          loading: false,
          awaitingOtp: true,
          clearError: true,
        );
        if (!completer.isCompleted) completer.complete();
      },
      codeAutoRetrievalTimeout: (String verificationId) {
        _verificationId = verificationId;
        // Auto-retrieval timed out; ensure OTP entry is available.
        if (!state.isAuthenticated && !state.awaitingOtp) {
          state = state.copyWith(
            loading: false,
            awaitingOtp: true,
            clearError: true,
          );
          if (!completer.isCompleted) completer.complete();
        }
      },
      timeout: const Duration(seconds: 60),
    );

    try {
      await completer.future.timeout(
        const Duration(seconds: 45),
        onTimeout: () {
          throw TimeoutException(
            _authL10n().otpSendTimedOut,
          );
        },
      );
    } on TimeoutException catch (e) {
      state = state.copyWith(
        loading: false,
        awaitingOtp: false,
        error: e.message ?? _authL10n().otpSendTimedOut,
      );
      rethrow;
    }
  }

  Future<void> _signInAndCreateSession({
    required AuthCredential credential,
    required String name,
    required String phone,
    required AppRole role,
  }) async {
    final cred = await FirebaseAuth.instance.signInWithCredential(credential);
    final idToken = await cred.user?.getIdToken();
    if (idToken == null) {
      throw StateError(_authL10n().sessionTokenFailed);
    }

    api.setToken(idToken);
    final session = await api.post('/api/v1/auth/session', body: {
      'name': name.trim(),
      'phone': phone,
      'role': role.name,
    });

    final userId = session['userId'] as String;
    await store.save(
      token: idToken,
      userId: userId,
      role: role.name,
      name: name.trim(),
    );

    _verificationId = null;
    _resendToken = null;
    _pendingName = null;
    _pendingPhone = null;
    _pendingRole = null;

    state = AuthState(
      token: idToken,
      userId: userId,
      role: role,
      name: name.trim(),
    );
    _logLoginCompletedIfAllowed(role);
  }

  /// Parent/guardian funnel only — never for child (Designed for Families).
  void _logLoginCompletedIfAllowed(AppRole role) {
    if (role == AppRole.child) return;
    unawaited(() async {
      // Ensure collection is on before the event (logout may have disabled it).
      await FirebaseAnalytics.instance.setAnalyticsCollectionEnabled(true);
      await FirebaseAnalytics.instance.logEvent(name: 'login_completed');
    }());
  }

  /// Move children from a legacy parent phone onto the current parent account.
  Future<int> recoverChildrenFromPhone(String previousPhone) async {
    if (state.role != AppRole.parent || state.token == null) {
      throw StateError(_authL10n().recoverParentsOnly);
    }
    // Do not flip auth.loading — that rebuilds shells and can crash the dialog route.
    try {
      var token = state.token!;
      if (!AppConfig.useDevAuth && Firebase.apps.isNotEmpty) {
        final refreshed =
            await FirebaseAuth.instance.currentUser?.getIdToken(true);
        if (refreshed != null) {
          token = refreshed;
          api.setToken(token);
        }
      }

      final phone = FirebaseAuth.instance.currentUser?.phoneNumber ??
          _pendingPhone ??
          '';
      if (phone.isEmpty) {
        throw StateError(_authL10n().phoneNotFoundRelogin);
      }

      final session = await api.post('/api/v1/auth/session', body: {
        'name': state.name ?? _authL10n().parentRoleFallback,
        'phone': phone,
        'role': AppRole.parent.name,
        'recoverFromPhone': normalizePhoneE164(previousPhone),
      });

      final userId = session['userId'] as String;
      final recovered = (session['recoveredChildren'] as num?)?.toInt() ?? 0;
      await store.save(
        token: token,
        userId: userId,
        role: AppRole.parent.name,
        name: state.name ?? _authL10n().parentRoleFallback,
      );
      // Preserve existing session fields; only refresh ids after recover.
      state = state.copyWith(
        token: token,
        userId: userId,
        role: AppRole.parent,
        clearError: true,
      );
      return recovered;
    } catch (e) {
      state = state.copyWith(error: _friendlyAuthError(e));
      rethrow;
    }
  }

  String _devUid(AppRole role, String phone) {
    final normalized = phone.replaceAll(RegExp(r'\D'), '');
    return '${role.name}_$normalized';
  }
}

String normalizePhoneE164(String raw) {
  final trimmed = raw.trim().replaceAll(RegExp(r'[\s\-]'), '');
  if (trimmed.startsWith('+')) {
    return '+${trimmed.substring(1).replaceAll(RegExp(r'\D'), '')}';
  }
  final digits = trimmed.replaceAll(RegExp(r'\D'), '');
  if (digits.startsWith('0')) {
    return '+62${digits.substring(1)}';
  }
  if (digits.startsWith('62')) {
    return '+$digits';
  }
  return '+$digits';
}

String _friendlyAuthError(Object e) {
  final l10n = _authL10n();
  if (e is FirebaseAuthException) {
    switch (e.code) {
      case 'invalid-phone-number':
        return l10n.phoneInvalidFormat;
      case 'too-many-requests':
        return l10n.tooManyAttempts;
      case 'invalid-verification-code':
        return l10n.invalidOtpCode;
      case 'session-expired':
        return l10n.otpExpiredResend;
      case 'missing-client-identifier':
        return l10n.appConfigIncomplete;
      default:
        return e.message ?? e.code;
    }
  }
  return e.toString();
}

AppLocalizations _authL10n() {
  final code = PlatformDispatcher.instance.locale.languageCode;
  final locale = code == 'en' ? const Locale('en') : const Locale('id');
  return lookupAppLocalizations(locale);
}
