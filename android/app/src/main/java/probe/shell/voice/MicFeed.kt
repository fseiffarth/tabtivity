package probe.shell.voice

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRouting
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognizerIntent
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import androidx.annotation.RequiresApi
import kotlin.math.abs

/**
 * The app's own recording, pinned to the phone's microphone, handed to the
 * recognizer through a pipe. One per utterance; [close] frees everything.
 */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
class MicFeed(context: Context, private val run: VoiceRun, onSession: (Int) -> Unit) {
    private val record: AudioRecord
    private val source: ParcelFileDescriptor
    private val sink: ParcelFileDescriptor
    private val worker: Thread
    @Volatile private var wanted = true
    @Volatile private var accepted = 0L
    @Volatile private var dropped = 0L
    @Volatile private var loudest = 0
    private var closed = false

    init {
        record = open()
        val pipe = try {
            check(record.state == AudioRecord.STATE_INITIALIZED) { "the microphone could not be opened" }
            onSession(record.audioSessionId)
            val microphone = context.getSystemService(AudioManager::class.java)
                .getDevices(AudioManager.GET_DEVICES_INPUTS)
                .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_MIC }
            if (microphone == null || !record.setPreferredDevice(microphone)) run.log("own recording: could not ask for the built-in microphone")
            record.addOnRoutingChangedListener(
                AudioRouting.OnRoutingChangedListener { run.log("own recording comes from ${deviceName(it.routedDevice?.type)}") },
                Handler(Looper.getMainLooper()),
            )
            ParcelFileDescriptor.createPipe()
        } catch (error: Exception) {
            record.release()
            throw error
        }
        source = pipe[0]
        sink = pipe[1]
        worker = Thread(::pump, "mic-feed")
        try {
            // A recognizer that never reads must not block the recording thread.
            Os.fcntlInt(sink.fileDescriptor, OsConstants.F_SETFL, OsConstants.O_NONBLOCK)
            record.startRecording()
            worker.start()
        } catch (error: Exception) {
            close()
            throw error
        }
    }

    @SuppressLint("MissingPermission") // The probe's button checks it.
    private fun open(): AudioRecord {
        val least = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        check(least > 0) { "16 kHz recording is not supported" }
        return AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(least, RATE),
        )
    }

    fun addTo(intent: Intent) {
        intent.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, source)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, RATE)
    }

    private fun pump() {
        val buffer = ByteArray(RATE / 5)
        try {
            while (wanted) {
                val read = record.read(buffer, 0, buffer.size)
                if (read <= 0) break
                for (at in 0 until read - 1 step 2) {
                    val sample = (buffer[at + 1].toInt() shl 8) or (buffer[at].toInt() and 0xff)
                    loudest = maxOf(loudest, abs(sample))
                }
                write(buffer, read)
            }
        } catch (error: Exception) {
            if (wanted) run.log("own recording failed: $error")
        }
    }

    private fun write(buffer: ByteArray, count: Int) {
        var from = 0
        while (from < count && wanted) {
            try {
                from += Os.write(sink.fileDescriptor, buffer, from, count - from).also { accepted += it }
            } catch (error: ErrnoException) {
                if (error.errno != OsConstants.EAGAIN) throw error
                dropped += count - from
                return
            }
        }
    }

    /** Returns how many bytes the pipe took. */
    fun close(): Long {
        if (closed) return accepted
        closed = true
        wanted = false
        try {
            if (record.recordingState == AudioRecord.RECORDSTATE_RECORDING) record.stop()
            worker.join(1_000)
        } finally {
            record.release()
            sink.close()
            source.close()
        }
        run.log("own recording: $accepted bytes taken, $dropped not taken, loudest sample $loudest of 32767")
        return accepted
    }

    private companion object {
        const val RATE = 16_000
    }
}
