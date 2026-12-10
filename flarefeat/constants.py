"""Shared constants. Change them here only."""
import pandas as pd

M_THRESH = 1.0e-5          # W/m^2, M1.0 on the TRUE (unscaled) flux scale
C_THRESH = 1.0e-6          # W/m^2, C1.0
XRS_FLOOR = 1.0e-9         # below this both channels are noise; clip before log10

# Legacy SWPC scaling on operational GOES-8..15 data. TRUE = scaled / factor.
SWPC_SCALE_LONG = 0.7      # 1-8 A  (xrsb)
SWPC_SCALE_SHORT = 0.85    # 0.5-4 A (xrsa)

# Cleaning
SPIKE_WINDOW_MIN = 15
SPIKE_K = 5.0
SPIKE_FLOOR_DEX = 0.05
SPIKE_MAX_RUN_MIN = 2
MAX_FILL_GAP_MIN = 30

# Flare detection (causal-ish: a peak needs +/- PEAK_WLEN//2 minutes of data to be confirmed)
PEAK_WLEN_MIN = 61
PEAK_MIN_RISE_RATIO = 1.4
CONFIRM_LAG = pd.Timedelta(minutes=PEAK_WLEN_MIN // 2 + 1)   # features ignore peaks newer than this

# Labels
HORIZON_H = 24
MIN_FUTURE_COVERAGE = 0.7

# Features
HOURS_SINCE_M_CAP = 720.0  # 30 days
SRS_MAX_AGE = pd.Timedelta(hours=48)
