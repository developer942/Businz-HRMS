package com.businz.hrms

import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

internal data class ParsedRecordingFilename(
    val brandParserKey: String,
    val rawLabel: String,
    val digitsInLabel: String,
    val isUnsavedPhoneNumber: Boolean,
    val filenameTimestampMs: Long?
)

internal data class CandidateRecordingFile(
    val documentUri: String,
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Long,
    val lastModifiedMs: Long,
    val audioDurationSec: Int?
)

internal data class SyncedOfficeCall(
    val callLogId: String,
    val deviceCallId: String,
    val phoneNumber: String,
    val contactName: String?,
    val callType: String,
    val startedAtMs: Long,
    val durationSeconds: Int,
    val simSlot: String
)

internal sealed class RecordingMatchResult {
    data class Matched(
        val call: SyncedOfficeCall,
        val brandParserKey: String,
        val timeDiffSeconds: Long,
        val durationDiffSeconds: Int?,
        val matchMethod: String
    ) : RecordingMatchResult()

    data class Ambiguous(val candidateCount: Int) : RecordingMatchResult()
    data class NoMatch(val reason: String) : RecordingMatchResult()
}

/**
 * Pluggable per-phone-brand filename parser interface.
 * Keeping each manufacturer's dialer filename pattern isolated makes it easy
 * to add dedicated parsers for Vivo, Oppo, Redmi, and Realme later without
 * modifying core matching or privacy rules.
 */
internal interface BrandRecordingFilenameParser {
    val brandKey: String
    fun matchesManufacturer(manufacturer: String): Boolean
    fun parseFilename(fileName: String, localTimeZone: TimeZone): ParsedRecordingFilename?
}

/**
 * Samsung One UI dialer parser (tested against real Samsung SM-S931B recordings):
 *   - "Call Bilali_261226_121054.m4a"
 *   - "Call recording Bilali_261226_121054.m4a"
 *   - "Call +91 98400 12345_261226_121054.m4a"
 *   - "Call A&B (Sales) - Chennai_261226_121054 (1).m4a"
 * Uses rightmost `_YYMMDD_HHMMSS` (or `_YYYYMMDD_HHMMSS`) extraction so names
 * containing underscores, spaces, brackets, or special characters parse cleanly.
 */
internal object SamsungRecordingFilenameParser : BrandRecordingFilenameParser {
    override val brandKey: String = "samsung"

    private val SUPPORTED_EXTS = setOf(
        "m4a", "mp4", "mp3", "aac", "amr", "awb", "3gp", "3gpp", "ogg", "opus", "wav", "flac"
    )
    private val TRAILING_TS_REGEX =
        Regex("""^(.*?)_(\d{6}|\d{8})_(\d{6})(?:\s*\(\d+\))?$""")
    private val PREFIX_REGEX =
        Regex("""^(?:call\s+recording|call\s+record|call)[\s_-]+""", RegexOption.IGNORE_CASE)

    override fun matchesManufacturer(manufacturer: String): Boolean =
        manufacturer.lowercase(Locale.US).contains("samsung")

    override fun parseFilename(fileName: String, localTimeZone: TimeZone): ParsedRecordingFilename? {
        val clean = fileName.trim()
        val dot = clean.lastIndexOf('.')
        if (dot <= 0 || dot >= clean.length - 1) return null
        val ext = clean.substring(dot + 1).lowercase(Locale.US)
        if (!SUPPORTED_EXTS.contains(ext)) return null

        val stem = clean.substring(0, dot).trim()
        val match = TRAILING_TS_REGEX.matchEntire(stem) ?: return null
        val beforeTs = match.groupValues[1].trim()
        val datePart = match.groupValues[2]
        val timePart = match.groupValues[3]

        val timestampMs = parseLocalDateTimeToUtcMs(datePart, timePart, localTimeZone) ?: return null
        val rawLabel = beforeTs.replace(PREFIX_REGEX, "").trim()
        val digits = rawLabel.replace(Regex("\\D"), "")
        val hasLetters = rawLabel.any { it.isLetter() }
        val isUnsavedNumber = digits.length >= 7 && !hasLetters

        return ParsedRecordingFilename(
            brandParserKey = brandKey,
            rawLabel = rawLabel,
            digitsInLabel = digits,
            isUnsavedPhoneNumber = isUnsavedNumber,
            filenameTimestampMs = timestampMs
        )
    }

    internal fun parseLocalDateTimeToUtcMs(
        datePart: String,
        timePart: String,
        localTimeZone: TimeZone
    ): Long? {
        return try {
            val year: Int
            val month: Int
            val day: Int
            if (datePart.length == 6) {
                year = 2000 + datePart.substring(0, 2).toInt()
                month = datePart.substring(2, 4).toInt()
                day = datePart.substring(4, 6).toInt()
            } else if (datePart.length == 8) {
                year = datePart.substring(0, 4).toInt()
                month = datePart.substring(4, 6).toInt()
                day = datePart.substring(6, 8).toInt()
            } else {
                return null
            }
            val hour = timePart.substring(0, 2).toInt()
            val minute = timePart.substring(2, 4).toInt()
            val second = timePart.substring(4, 6).toInt()

            val cal = Calendar.getInstance(localTimeZone).apply {
                isLenient = false
                set(Calendar.YEAR, year)
                set(Calendar.MONTH, month - 1)
                set(Calendar.DAY_OF_MONTH, day)
                set(Calendar.HOUR_OF_DAY, hour)
                set(Calendar.MINUTE, minute)
                set(Calendar.SECOND, second)
                set(Calendar.MILLISECOND, 0)
            }
            cal.timeInMillis
        } catch (_: Exception) {
            null
        }
    }
}

/**
 * Fallback parser for non-Samsung Android phones until brand-specific parsers
 * (Vivo, Oppo, Redmi, Realme) are added to [CallRecordingParserRegistry].
 */
internal object GenericRecordingFilenameParser : BrandRecordingFilenameParser {
    override val brandKey: String = "generic"

    private val SUPPORTED_EXTS = setOf(
        "m4a", "mp4", "mp3", "aac", "amr", "awb", "3gp", "3gpp", "ogg", "opus", "wav", "flac"
    )
    private val GENERIC_TS_REGEX =
        Regex("""^(.*?)[_\-\s](\d{6}|\d{8})[_\-\s]?(\d{6})(?:\s*\(\d+\))?$""")
    private val PREFIX_REGEX =
        Regex("""^(?:call\s+recording|call\s+record|record|call)[\s_-]+""", RegexOption.IGNORE_CASE)

    override fun matchesManufacturer(manufacturer: String): Boolean = true

    override fun parseFilename(fileName: String, localTimeZone: TimeZone): ParsedRecordingFilename? {
        val clean = fileName.trim()
        val dot = clean.lastIndexOf('.')
        if (dot <= 0 || dot >= clean.length - 1) return null
        val ext = clean.substring(dot + 1).lowercase(Locale.US)
        if (!SUPPORTED_EXTS.contains(ext)) return null

        val stem = clean.substring(0, dot).trim()
        val match = GENERIC_TS_REGEX.matchEntire(stem)
        if (match != null) {
            val rawLabel = match.groupValues[1].trim().replace(PREFIX_REGEX, "").trim()
            val tsMs = SamsungRecordingFilenameParser.parseLocalDateTimeToUtcMs(
                match.groupValues[2],
                match.groupValues[3],
                localTimeZone
            )
            val digits = rawLabel.replace(Regex("\\D"), "")
            val hasLetters = rawLabel.any { it.isLetter() }
            return ParsedRecordingFilename(
                brandParserKey = brandKey,
                rawLabel = rawLabel,
                digitsInLabel = digits,
                isUnsavedPhoneNumber = digits.length >= 7 && !hasLetters,
                filenameTimestampMs = tsMs
            )
        }

        // No parseable timestamp in filename -> still return label so matcher can
        // use file lastModified - audioDuration only when unambiguous.
        val rawLabel = stem.replace(PREFIX_REGEX, "").trim()
        val digits = rawLabel.replace(Regex("\\D"), "")
        val hasLetters = rawLabel.any { it.isLetter() }
        return ParsedRecordingFilename(
            brandParserKey = brandKey,
            rawLabel = rawLabel,
            digitsInLabel = digits,
            isUnsavedPhoneNumber = digits.length >= 7 && !hasLetters,
            filenameTimestampMs = null
        )
    }
}

/**
 * Registry resolving the right brand-specific filename parser.
 * Future brand parsers (Vivo, Oppo, Redmi, Realme) register cleanly here.
 */
internal object CallRecordingParserRegistry {
    private val brandParsers: List<BrandRecordingFilenameParser> = listOf(
        SamsungRecordingFilenameParser
        // Future brand parsers plug in cleanly right here:
        // VivoRecordingFilenameParser,
        // OppoRecordingFilenameParser,
        // RedmiRecordingFilenameParser,
        // RealmeRecordingFilenameParser
    )

    fun parserForManufacturer(manufacturer: String): BrandRecordingFilenameParser {
        val clean = manufacturer.trim()
        return brandParsers.firstOrNull { it.matchesManufacturer(clean) }
            ?: GenericRecordingFilenameParser
    }
}

/**
 * Strict, ambiguity-proof matcher linking an existing dialer audio file to an
 * already-synced Office SIM call made AFTER recording consent:
 *   1. Time first (filename time checked against call start with small start tolerance)
 *   2. Duration second (compares MediaMetadataRetriever audio duration vs call duration)
 *   3. Contact name or unsaved phone number third (handles special characters & Unicode)
 *   4. If TWO OR MORE calls could match -> returns [RecordingMatchResult.Ambiguous] (DO NOT UPLOAD!)
 */
internal object CallRecordingMatcher {
    private val GENERIC_PLACEHOLDER_LABELS = setOf(
        "", "unknown", "private", "privatenumber", "withheld", "restricted",
        "anonymous", "call", "callrecording", "recording", "voice"
    )

    private const val START_EARLY_TOLERANCE_SEC = -15L
    private const val START_LATE_TOLERANCE_SEC = 60L

    fun normalizeName(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        return raw
            .lowercase(Locale.ROOT)
            .replace(Regex("[^\\p{L}\\p{N}]"), "")
    }

    fun phoneLastDigits(raw: String?): String {
        val digits = (raw ?: "").replace(Regex("\\D"), "")
        return if (digits.length >= 10) digits.takeLast(10) else digits
    }

    fun matchRecordingToCalls(
        file: CandidateRecordingFile,
        eligibleCalls: List<SyncedOfficeCall>,
        recordingConsentAcceptedAtMs: Long,
        manufacturer: String,
        localTimeZone: TimeZone = TimeZone.getDefault()
    ): RecordingMatchResult {
        if (eligibleCalls.isEmpty()) {
            return RecordingMatchResult.NoMatch("No eligible synced office SIM calls")
        }

        val parser = CallRecordingParserRegistry.parserForManufacturer(manufacturer)
        val parsed = parser.parseFilename(file.fileName, localTimeZone)
            ?: return RecordingMatchResult.NoMatch("Unsupported audio filename format")

        // Determine candidate call-start timestamp from filename first (or fallback to lastModified - audioDuration)
        val estimatedStartMs: Long = parsed.filenameTimestampMs ?: run {
            val dur = file.audioDurationSec
            if (dur != null && dur > 0 && file.lastModifiedMs > 0L) {
                file.lastModifiedMs - dur * 1000L
            } else {
                return RecordingMatchResult.NoMatch("Recording timestamp could not be determined")
            }
        }

        // Strict pre-consent guard on the file itself
        if (estimatedStartMs < recordingConsentAcceptedAtMs - 15_000L) {
            return RecordingMatchResult.NoMatch("Recording pre-dates employee recording consent")
        }

        val normFileLabel = normalizeName(parsed.rawLabel)
        val filePhoneDigits = phoneLastDigits(parsed.digitsInLabel)
        val hasMeaningfulName = normFileLabel.isNotEmpty() && !GENERIC_PLACEHOLDER_LABELS.contains(normFileLabel)

        data class ScoredCandidate(
            val call: SyncedOfficeCall,
            val timeDiffSec: Long,
            val durDiffSec: Int?,
            val matchMethod: String
        )

        val matchedCandidates = mutableListOf<ScoredCandidate>()

        for (call in eligibleCalls) {
            // Only already-synced connected calls made AFTER recording consent
            if (call.startedAtMs < recordingConsentAcceptedAtMs) continue
            if (call.callType != "incoming" && call.callType != "outgoing") continue
            if (call.durationSeconds <= 0) continue

            // --- GATE 1: TIME FIRST (filename time checked against call start) ---
            val deltaStartSec = (estimatedStartMs - call.startedAtMs) / 1000L
            if (deltaStartSec < START_EARLY_TOLERANCE_SEC || deltaStartSec > START_LATE_TOLERANCE_SEC) {
                continue
            }
            // Recording start cannot occur after the call has already ended (+15s jitter)
            val maxAllowedStartMs = call.startedAtMs + (call.durationSeconds + 75L) * 1000L
            if (estimatedStartMs > maxAllowedStartMs) continue

            // --- GATE 2: DURATION SECOND ---
            var durDiffSec: Int? = null
            if (file.audioDurationSec != null && file.audioDurationSec > 0) {
                val diff = abs(file.audioDurationSec - call.durationSeconds)
                val maxAllowedDiff = max(8, min(20, (call.durationSeconds * 0.20).toInt()))
                if (diff > maxAllowedDiff) continue
                if (file.audioDurationSec > call.durationSeconds + 15) continue
                durDiffSec = diff
            }

            // --- GATE 3: CONTACT NAME OR UNSAVED PHONE NUMBER ---
            var matchMethod = "time_duration"
            if (parsed.isUnsavedPhoneNumber && filePhoneDigits.length >= 7) {
                val callDigits = phoneLastDigits(call.phoneNumber)
                val minLen = min(filePhoneDigits.length, callDigits.length)
                if (minLen < 7) continue
                if (filePhoneDigits.takeLast(minLen) != callDigits.takeLast(minLen)) {
                    continue
                }
                matchMethod = "time_duration_number"
            } else if (hasMeaningfulName) {
                val normCallContact = normalizeName(call.contactName)
                if (normCallContact.isNotEmpty()) {
                    val exactOrTruncatedMatch =
                        normFileLabel == normCallContact ||
                        (normFileLabel.length >= 3 && normCallContact.startsWith(normFileLabel)) ||
                        (normCallContact.length >= 3 && normFileLabel.startsWith(normCallContact)) ||
                        (normFileLabel.length >= 4 && normCallContact.contains(normFileLabel)) ||
                        (normCallContact.length >= 4 && normFileLabel.contains(normCallContact))
                    if (!exactOrTruncatedMatch) {
                        continue
                    }
                    matchMethod = "time_duration_name"
                } else {
                    // CallLog cached name empty while filename has contact name:
                    // only accept under tighter time + duration bounds
                    if (deltaStartSec < -10L || deltaStartSec > 45L) continue
                    if (durDiffSec != null && durDiffSec > 6) continue
                    matchMethod = "time_duration_strict"
                }
            }

            matchedCandidates.add(
                ScoredCandidate(
                    call = call,
                    timeDiffSec = deltaStartSec,
                    durDiffSec = durDiffSec,
                    matchMethod = matchMethod
                )
            )
        }

        // --- GATE 4: STRICT AMBIGUITY GUARD ("If two calls could match, do not upload") ---
        if (matchedCandidates.isEmpty()) {
            return RecordingMatchResult.NoMatch("No call matched time, duration, and name/number rules")
        }
        if (matchedCandidates.size > 1) {
            return RecordingMatchResult.Ambiguous(matchedCandidates.size)
        }

        val winner = matchedCandidates.first()
        return RecordingMatchResult.Matched(
            call = winner.call,
            brandParserKey = parsed.brandParserKey,
            timeDiffSeconds = winner.timeDiffSec,
            durationDiffSeconds = winner.durDiffSec,
            matchMethod = winner.matchMethod
        )
    }
}
