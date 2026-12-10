package com.luminarasuite.app.feature.orbit

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.luminarasuite.app.core.network.ActivityResult
import com.luminarasuite.app.core.network.OrbitRepository
import com.luminarasuite.app.core.orbit.HomeFeed
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

internal sealed interface HomeUi {
    data object Loading : HomeUi

    /** No cards yet, or the feed does not exist yet: the one "Give Auditor your website" card. */
    data object Empty : HomeUi

    data class Content(
        val feed: HomeFeed,
    ) : HomeUi

    data class Error(
        val message: String,
    ) : HomeUi
}

/** One per account (the screen keys it). The feed is account-wide, so no project is sent. */
internal class HomeViewModel(
    private val orbit: OrbitRepository,
) : ViewModel() {
    private val _ui = MutableStateFlow<HomeUi>(HomeUi.Loading)
    val ui: StateFlow<HomeUi> = _ui.asStateFlow()

    private val _dismissed = MutableStateFlow<Set<String>>(emptySet())

    /** Suggestions the person said "Not now" to, for this session only. */
    val dismissed: StateFlow<Set<String>> = _dismissed.asStateFlow()

    private var job: Job? = null

    /** A newer refresh replaces an older one still in flight. */
    fun refresh() {
        job?.cancel()
        if (_ui.value !is HomeUi.Content) _ui.value = HomeUi.Loading
        job =
            viewModelScope.launch {
                _ui.value =
                    when (val result = orbit.activity()) {
                        is ActivityResult.Cards ->
                            HomeFeed.from(result.cards).let { if (it.isEmpty) HomeUi.Empty else HomeUi.Content(it) }
                        ActivityResult.NotAvailable -> HomeUi.Empty
                        is ActivityResult.Failed -> HomeUi.Error(result.message)
                    }
            }
    }

    fun notNow(cardId: String) = _dismissed.update { it + cardId }
}
