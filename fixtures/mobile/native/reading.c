/* A pure int32 function for static Ghidra return-model tests.
 * The application fixture supplies a separate Android UI. No hardware APIs. */
#include <stdint.h>
__attribute__((visibility("default")))
int32_t whole_fahrenheit(int32_t sample) {
    return (sample * 9) / 5 + 32;
}

__attribute__((visibility("protected"), noinline))
int32_t double_sample(int32_t sample) {
    return sample * 2;
}

__attribute__((visibility("default")))
int32_t scaled_sample(int32_t sample) {
    return double_sample(sample) + 32;
}

__attribute__((visibility("default")))
int32_t adjust_reading(int32_t sample) {
    return sample + 5;
}
