"""flarefeat: shared cleaning + feature code for the M1.0+/24h solar flare forecaster.

Training and live inference must both go through build_features() so the
two can never drift apart.
"""
from .features import build_features, WINDOWS_H
from .labels import make_labels
from .flares import detect_flares, flux_to_class
from .cleaning import clean_xrs_channel, undo_swpc_scaling, combine_satellites

__all__ = ["build_features", "WINDOWS_H", "make_labels", "detect_flares",
           "flux_to_class", "clean_xrs_channel", "undo_swpc_scaling",
           "combine_satellites"]
