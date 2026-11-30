"""Docstring."""
import os

def main(argv=None):
    names = [n for n in os.listdir('.') if n.endswith('.py')]
    for i, n in enumerate(names):
        print(f"{i}: {n}")  # comment
    return 0
