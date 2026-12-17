from dataclasses import dataclass

import torch
from torch import nn


@dataclass
class NetConfig:
    n_layer: int = 4
    n_embd: int = 128


class Block(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.fc = nn.Linear(config.n_embd, config.n_embd)

    def forward(self, x):
        return x + self.fc(x)


class Net(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.blocks = nn.ModuleList([Block(config) for _ in range(config.n_layer)])
        self.head = nn.Linear(config.n_embd, 2)

    def forward(self, x):
        for block in self.blocks:
            x = block(x)
        return self.head(x)

    def generate(self, x, steps):
        for _ in range(steps):
            x = self(x)
        return x
