package com.tursinalabs.pulangaman

import android.content.Context
import com.google.android.gms.tasks.Tasks
import com.google.firebase.auth.FirebaseAuth
import java.util.concurrent.TimeUnit

/** Sign-in token for uploads made while the Flutter app may not be running. */
object ApiToken {
    fun isSignedIn(context: Context): Boolean {
        val saved = context
            .getSharedPreferences(LocationTrackingService.PREFS_NAME, Context.MODE_PRIVATE)
            .getString(LocationTrackingService.KEY_TOKEN, null)
        if (saved.isNullOrBlank()) return false
        return saved.startsWith("dev:") || FirebaseAuth.getInstance().currentUser != null
    }

    /**
     * A valid token, or null when signed out. Firebase tokens last an hour, so
     * the one the app saved is only used for local test sign-ins ("dev:").
     * Blocks on the network: never call on the main thread.
     */
    fun current(context: Context): String? {
        val saved = context
            .getSharedPreferences(LocationTrackingService.PREFS_NAME, Context.MODE_PRIVATE)
            .getString(LocationTrackingService.KEY_TOKEN, null)
        if (saved.isNullOrBlank()) return null
        if (saved.startsWith("dev:")) return saved
        val user = FirebaseAuth.getInstance().currentUser ?: return null
        return Tasks.await(user.getIdToken(false), 15, TimeUnit.SECONDS).token
    }
}
