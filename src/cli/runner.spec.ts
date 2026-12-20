import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { executeCliCommand, runOneShot } from './runner';

jest.mock('../app.module', () => ({ AppModule: class {} }));

describe('runOneShot', () => {
  const close = jest.fn().mockResolvedValue(undefined);
  const runAgenticSearch = jest.fn();
  let exit: jest.SpyInstance;
  let create: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    create = jest
      .spyOn(NestFactory, 'createApplicationContext')
      .mockResolvedValue({ get: () => ({ runAgenticSearch }), close } as never);
  });

  afterEach(() => jest.restoreAllMocks());

  it('returns a code and closes the app without ending the process', async () => {
    runAgenticSearch.mockResolvedValueOnce([]);
    expect(await runOneShot({ command: 'search' })).toBe(0);
    runAgenticSearch.mockRejectedValueOnce(new Error('boom'));
    expect(await runOneShot({ command: 'search' })).toBe(1);
    expect(close).toHaveBeenCalledTimes(2);
    expect(exit).not.toHaveBeenCalled();
  });

  it('survives a bootstrap failure such as PostgreSQL offline', async () => {
    create.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    expect(await runOneShot({ command: 'search' })).toBe(1);
    expect(create).toHaveBeenCalledWith(expect.anything(), {
      abortOnError: false,
    });
    expect(exit).not.toHaveBeenCalled();
  });

  it('keeps exiting with the code for direct subcommands', async () => {
    runAgenticSearch.mockRejectedValueOnce(new Error('boom'));
    await executeCliCommand({ command: 'search' });
    expect(exit).toHaveBeenCalledWith(1);
  });
});
